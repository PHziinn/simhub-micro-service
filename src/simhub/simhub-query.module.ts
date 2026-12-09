import {
  BadGatewayException,
  Injectable,
  Logger,
  Module,
  OnApplicationBootstrap,
  OnModuleDestroy,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { asRecord, paginated } from "../common/projection";
import { SimHubClient } from "./simhub.client";
import { SimHubModule } from "./simhub.module";

@Injectable()
export class N1Scope {
  private readonly tickets: Set<string>;
  constructor(config: ConfigService) {
    const values = (key: string) =>
      new Set(
        config
          .get<string>(key, "")
          .split(",")
          .map((v) => v.trim())
          .filter(Boolean),
      );
    this.tickets = values("ACCA_N1_ALLOWED_TICKETS");
  }
  school(inep: unknown): boolean {
    return typeof inep === "string" && /^\d{8}$/.test(inep);
  }
  chamado(value: Record<string, unknown>): boolean {
    return !this.tickets.size || this.tickets.has(String(value.ticket));
  }
}

interface Snapshot {
  loader: () => Promise<unknown>;
  value?: unknown;
  updatedAt?: number;
  nextRefreshAt: number;
  pending?: Promise<void>;
  failures: number;
}

// Only projected, authorized results are retained. No raw upstream page is cached.
@Injectable()
export class QueryCache implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(QueryCache.name);
  private readonly snapshots = new Map<"chamados" | "contatos", Snapshot>();
  private timer?: NodeJS.Timeout;
  private refreshing?: Promise<void>;
  private stopping = false;
  private readonly entries = new Map<
    string,
    { expires: number; value: unknown }
  >();
  private readonly pending = new Map<string, Promise<unknown>>();
  constructor(private readonly config: ConfigService) {}
  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.tick(), 1000);
    this.timer.unref();
  }
  async onModuleDestroy() {
    this.stopping = true;
    clearInterval(this.timer);
    await Promise.allSettled([
      ...(this.refreshing ? [this.refreshing] : []),
      ...[...this.snapshots.values()].flatMap((entry) =>
        entry.pending ? [entry.pending] : [],
      ),
    ]);
  }
  private usable(entry: Snapshot) {
    return (
      entry.updatedAt !== undefined &&
      Date.now() - entry.updatedAt <
        this.config.get<number>("SIMHUB_SNAPSHOT_MAX_AGE_MS", 300000)
    );
  }
  // Passive readiness: data can remain usable while the upstream is throttling.
  hasUsableSnapshots() {
    if (!this.snapshots.size) return false;
    for (const entry of this.snapshots.values()) {
      if (!this.usable(entry)) throw new ServiceUnavailableException();
    }
    return true;
  }
  async snapshot<T>(
    key: "chamados" | "contatos",
    loader: () => Promise<T>,
  ): Promise<T> {
    let entry = this.snapshots.get(key);
    if (!entry) {
      entry = { loader, nextRefreshAt: 0, failures: 0 };
      this.snapshots.set(key, entry);
    }
    // Reads never initiate a refresh while the local copy is usable.
    if (this.usable(entry)) return structuredClone(entry.value) as T;
    if (!entry.pending && Date.now() < entry.nextRefreshAt)
      throw new ServiceUnavailableException();
    try {
      await this.refresh(key, entry);
    } catch (error) {
      if (entry.updatedAt !== undefined)
        throw new ServiceUnavailableException();
      throw error;
    }
    if (!this.usable(entry)) throw new ServiceUnavailableException();
    return structuredClone(entry.value) as T;
  }
  private refresh(
    key: "chamados" | "contatos",
    entry: Snapshot,
  ): Promise<void> {
    if (entry.pending) return entry.pending;
    const interval = this.config.get<number>(
      "SIMHUB_SNAPSHOT_REFRESH_MS",
      60000,
    );
    const task = Promise.resolve()
      .then(entry.loader)
      .then((value) => {
        // A complete, validated scan replaces the previous copy atomically.
        entry.value = structuredClone(value);
        entry.updatedAt = Date.now();
        entry.failures = 0;
        entry.nextRefreshAt = Date.now() + interval;
        this.logger.log({ event: "simhub_snapshot_refreshed", resource: key });
      })
      .catch((error: unknown) => {
        entry.failures++;
        entry.nextRefreshAt =
          Date.now() +
          Math.min(300000, interval * 2 ** Math.min(entry.failures - 1, 8));
        this.logger.warn({
          event: "simhub_snapshot_refresh_failed",
          resource: key,
        });
        throw error;
      })
      .finally(() => {
        entry.pending = undefined;
      });
    entry.pending = task;
    return task;
  }
  async tick() {
    if (this.stopping || this.refreshing) return;
    this.refreshing = (async () => {
      // Serialize resource refreshes to avoid a burst against the upstream quota.
      for (const [key, entry] of this.snapshots) {
        if (this.stopping) return;
        if (Date.now() >= entry.nextRefreshAt) {
          await this.refresh(key, entry).catch(() => undefined);
        }
      }
    })();
    try {
      await this.refreshing;
    } finally {
      this.refreshing = undefined;
    }
  }
  clear() {
    this.entries.clear();
    this.snapshots.clear();
  }
  async get<T>(key: string, loader: () => Promise<T>): Promise<T> {
    const entry = this.entries.get(key);
    if (entry && entry.expires > Date.now()) {
      this.entries.delete(key);
      this.entries.set(key, entry);
      return structuredClone(entry.value) as T;
    }
    this.entries.delete(key);
    const running = this.pending.get(key);
    if (running) return structuredClone(await running) as T;
    const max = this.config.get<number>("SIMHUB_CACHE_MAX_ENTRIES", 200);
    if (this.pending.size >= max) throw new ServiceUnavailableException();
    const task = Promise.resolve().then(loader);
    this.pending.set(key, task);
    try {
      const value = await task;
      const now = Date.now();
      for (const [cacheKey, cached] of this.entries) {
        if (cached.expires <= now) this.entries.delete(cacheKey);
      }
      while (this.entries.size >= max)
        this.entries.delete(this.entries.keys().next().value!);
      this.entries.set(key, {
        value: structuredClone(value),
        expires:
          now + this.config.get<number>("SIMHUB_QUERY_CACHE_TTL_MS", 30000),
      });
      return structuredClone(value);
    } finally {
      this.pending.delete(key);
    }
  }
}

@Injectable()
export class SimHubPages {
  constructor(
    private readonly client: SimHubClient,
    private readonly config: ConfigService,
  ) {}
  async *read(
    path: "chamados" | "agenda-contatos",
    params: Record<string, string | number> = {},
  ) {
    let expectedTotal: number | undefined;
    let expectedPages: number | undefined;
    const maxPages = this.config.get<number>("SIMHUB_MAX_QUERY_PAGES", 1000);
    for (let page = 1; page <= maxPages; page++) {
      const result = paginated(
        await this.client.request("GET", path, {
          params: { ...params, page, limit: 20 },
        }),
        asRecord,
      );
      if (
        result.page !== page ||
        result.limit !== 20 ||
        result.totalPages !== Math.ceil(result.total / result.limit) ||
        (expectedTotal !== undefined &&
          (result.total !== expectedTotal ||
            result.totalPages !== expectedPages)) ||
        result.data.length !==
          Math.min(
            result.limit,
            Math.max(0, result.total - (page - 1) * result.limit),
          )
      ) {
        throw new BadGatewayException(
          "Paginação SimHub inválida ou alterada durante a consulta",
        );
      }
      expectedTotal = result.total;
      expectedPages = result.totalPages;
      for (const item of result.data) yield item;
      if (page >= result.totalPages) return;
    }
    // Never return partial data or inaccurate totals when the safety limit is reached.
    throw new ServiceUnavailableException(
      "Limite de páginas da consulta excedido",
    );
  }
}

@Module({
  imports: [SimHubModule],
  providers: [N1Scope, QueryCache, SimHubPages],
  exports: [N1Scope, QueryCache, SimHubPages],
})
export class SimHubQueryModule {}
