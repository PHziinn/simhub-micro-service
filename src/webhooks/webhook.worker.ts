import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
  NotFoundException,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { PrismaService } from "../database/prisma.service";
import { AccaWebhookJob, Prisma } from "../generated/prisma/client";
import { ChamadosService } from "../chamados/chamados.module";
import { SimHubClient } from "../simhub/simhub.client";
import { QueryCache } from "../simhub/simhub-query.module";
import { technicalNote, validateAccaEvent } from "./acca-contract";

const LEASE_MS = 120_000;
const MAX_ATTEMPTS = 8;

@Injectable()
export class AccaWebhookWorker
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(AccaWebhookWorker.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private stopping = false;
  constructor(
    private readonly prisma: PrismaService,
    private readonly chamados: ChamadosService,
    private readonly client: SimHubClient,
    private readonly cache: QueryCache,
  ) {}

  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.tick(), 5000);
    this.timer.unref();
    void this.tick();
  }

  async onModuleDestroy() {
    this.stopping = true;
    clearInterval(this.timer);
    await this.running;
  }

  // Database leases coordinate replicas. A lost read lease can be retried;
  // a lost WRITING lease must never cause a second POST.
  async tick(): Promise<void> {
    if (this.stopping || this.running) return;
    this.running = this.drain().catch(() => {
      this.logger.error({ event: "acca_worker_failed" });
    });
    try {
      await this.running;
    } finally {
      this.running = undefined;
    }
  }

  private async drain() {
    for (let i = 0; i < 25 && !this.stopping; i++) {
      const job = await this.claim();
      if (!job) return;
      if (job.status === "UNCERTAIN") continue;
      await this.process(job);
    }
  }

  private async claim(): Promise<AccaWebhookJob | null> {
    const now = new Date();
    const eligible: Prisma.AccaWebhookJobWhereInput = {
      OR: [
        { status: { in: ["PENDING", "RETRY"] }, nextAttemptAt: { lte: now } },
        { status: { in: ["PROCESSING", "WRITING"] }, leaseUntil: { lte: now } },
      ],
    };
    return this.prisma.$transaction(async (tx) => {
      const candidate = await tx.accaWebhookJob.findFirst({
        where: eligible,
        orderBy: { nextAttemptAt: "asc" },
      });
      if (!candidate) return null;
      const uncertain = candidate.status === "WRITING";
      const status = uncertain ? "UNCERTAIN" : "PROCESSING";
      const token = randomUUID();
      const updated = await tx.accaWebhookJob.updateMany({
        where: {
          ...eligible,
          id: candidate.id,
          status: candidate.status,
          leaseToken: candidate.leaseToken,
        },
        data: {
          status,
          leaseToken: token,
          leaseUntil: new Date(now.getTime() + LEASE_MS),
          ...(!uncertain
            ? { attempts: { increment: 1 } }
            : { lastError: "WRITE_INTERRUPTED" }),
        },
      });
      if (updated.count !== 1) return null;
      await tx.accaWebhookAudit.create({
        data: {
          jobId: candidate.id,
          action: uncertain ? "WRITE_INTERRUPTED" : "PROCESSING",
        },
      });
      return tx.accaWebhookJob.findUniqueOrThrow({
        where: { id: candidate.id },
      });
    });
  }

  private async transition(
    job: AccaWebhookJob,
    from: string,
    status: string,
    data: Prisma.AccaWebhookJobUpdateManyMutationInput = {},
    action = status,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const result = await tx.accaWebhookJob.updateMany({
        where: {
          id: job.id,
          status: from,
          leaseToken: job.leaseToken,
          ...(status === "WRITING" ? { leaseUntil: { gt: new Date() } } : {}),
        },
        data: { ...data, status },
      });
      if (result.count !== 1) return false;
      await tx.accaWebhookAudit.create({ data: { jobId: job.id, action } });
      return true;
    });
  }

  private async process(job: AccaWebhookJob) {
    let note: string;
    let id: string;
    try {
      const event = validateAccaEvent(job.payload);
      note = technicalNote(event);
      if (note.length > 10000) {
        await this.transition(job, "PROCESSING", "FAILED", {
          lastError: "NOTE_TOO_LONG",
        });
        return;
      }
      const chamado: Record<string, unknown> = await this.chamados.byTicket(
        event.ticket,
      );
      const value = chamado.id;
      if (!(
        (typeof value === "number" &&
          Number.isSafeInteger(value) &&
          value > 0) ||
        (typeof value === "string" && /^[1-9]\d*$/.test(value))
      ))
        throw new Error("INVALID_INTERNAL_ID");
      id = String(value);
    } catch (error) {
      const missing = error instanceof NotFoundException;
      const exhausted = job.attempts >= MAX_ATTEMPTS;
      await this.transition(
        job,
        "PROCESSING",
        missing ? "NOT_FOUND" : exhausted ? "FAILED" : "RETRY",
        {
          lastError: missing
            ? "TICKET_NOT_FOUND_OR_OUT_OF_SCOPE"
            : "LOOKUP_FAILED",
          nextAttemptAt: new Date(
            Date.now() +
              Math.min(
                3_600_000,
                5000 * 2 ** Math.min(job.attempts, MAX_ATTEMPTS),
              ),
          ),
        },
      );
      return;
    }

    // Commit the intention BEFORE the side effect. Recovery quarantines WRITING.
    if (
      !(await this.transition(job, "PROCESSING", "WRITING", {
        internalTicketId: id,
        leaseUntil: new Date(Date.now() + LEASE_MS),
      }))
    )
      return;
    try {
      await this.client.request("POST", `chamados/${id}/notas`, {
        data: { nota: note },
      });
    } catch {
      await this.transition(job, "WRITING", "UNCERTAIN", {
        lastError: "NOTE_DELIVERY_UNCERTAIN",
      });
      return;
    }
    // If this commit fails, leave WRITING for recovery as UNCERTAIN; never retry POST.
    await this.transition(job, "WRITING", "SUCCEEDED", {
      completedAt: new Date(),
      lastError: null,
    });
    this.cache.clear();
  }
}
