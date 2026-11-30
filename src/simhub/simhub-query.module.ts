import {
  BadGatewayException,
  Injectable,
  Module,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { asRecord, paginated } from "../common/projection";
import { SimHubClient } from "./simhub.client";
import { SimHubModule } from "./simhub.module";

@Injectable()
export class N1Scope {
  private readonly schools: Set<string>;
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
    this.schools = values("ACCA_N1_ALLOWED_INEPS");
    this.tickets = values("ACCA_N1_ALLOWED_TICKETS");
  }
  school(inep: unknown): boolean {
    return (
      typeof inep === "string" && /^\d{8}$/.test(inep) && this.schools.has(inep)
    );
  }
  enabled(): boolean {
    return this.schools.size > 0;
  }
  chamado(value: Record<string, unknown>): boolean {
    return (
      this.school(value.escola_inep) &&
      (!this.tickets.size || this.tickets.has(String(value.ticket)))
    );
  }
}

// Only projected, authorized results are retained. No raw upstream page is cached.
@Injectable()
export class QueryCache {
  private readonly entries = new Map<
    string,
    { expires: number; value: unknown }
  >();
  private readonly pending = new Map<string, Promise<unknown>>();
  constructor(private readonly config: ConfigService) {}
  clear() {
    this.entries.clear();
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
