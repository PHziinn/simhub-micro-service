import "reflect-metadata";
import { BadGatewayException, Logger, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { randomUUID } from "node:crypto";
import { PrismaService } from "../src/database/prisma.service";
import { WebhooksService } from "../src/webhooks/webhooks.module";
import { AccaWebhookWorker } from "../src/webhooks/webhook.worker";
import { ChamadosService } from "../src/chamados/chamados.module";
import { SimHubClient } from "../src/simhub/simhub.client";
import { QueryCache } from "../src/simhub/simhub-query.module";
import { accaEvent } from "./acca.fixture";

describe("Durable ACCA inbox and worker with PostgreSQL", () => {
  let prisma: PrismaService;
  let service: WebhooksService;
  const prefix = `acca-test-${randomUUID()}`;
  const lookup = jest.fn();
  const send = jest.fn();
  const clear = jest.fn();
  let sequence = 0;
  const workers: AccaWebhookWorker[] = [];
  const worker = () => {
    const instance = new AccaWebhookWorker(
      prisma,
      { byTicket: lookup } as unknown as ChamadosService,
      { request: send } as unknown as SimHubClient,
      { clear } as unknown as QueryCache,
    );
    workers.push(instance);
    return instance;
  };
  async function receive(override: Record<string, unknown> = {}) {
    const event = {
      ...accaEvent,
      ticket: `${prefix}-${++sequence}`,
      evento_id: randomUUID(),
      ...override,
    };
    const raw = Buffer.from(JSON.stringify(event));
    const receipt = await service.receive(event, raw);
    const job = await prisma.accaWebhookJob.findUniqueOrThrow({
      where: { ticket: event.ticket },
    });
    return { event, raw, receipt, job };
  }
  const readJob = (id: string) =>
    prisma.accaWebhookJob.findUniqueOrThrow({ where: { id } });
  beforeAll(async () => {
    const url = process.env.TEST_DATABASE_URL;
    if (!url || !new URL(url).pathname.endsWith("_test"))
      throw new Error(
        "TEST_DATABASE_URL exige banco dedicado terminado em _test",
      );
    prisma = new PrismaService(new ConfigService({ DATABASE_URL: url }));
    await prisma.$connect();
    service = new WebhooksService(prisma);
    jest.spyOn(Logger.prototype, "error").mockImplementation();
  });
  beforeEach(() => {
    lookup.mockReset().mockResolvedValue({ id: 1183 });
    send.mockReset().mockResolvedValue({});
    clear.mockClear();
  });
  afterEach(async () => {
    await Promise.all(workers.splice(0).map((w) => w.onModuleDestroy()));
    await prisma.accaWebhookAudit.deleteMany({
      where: { job: { ticket: { startsWith: prefix } } },
    });
    await prisma.accaWebhookEvent.deleteMany({
      where: { ticket: { startsWith: prefix } },
    });
    await prisma.accaWebhookJob.deleteMany({
      where: { ticket: { startsWith: prefix } },
    });
  });
  afterAll(async () => {
    await prisma?.$disconnect();
    jest.restoreAllMocks();
  });

  it("stores original bytes and audit before processing; deduplicates retries and manual redeliveries", async () => {
    const { event, raw, job, receipt } = await receive();
    expect(send).not.toHaveBeenCalled();
    const saved = await prisma.accaWebhookEvent.findUniqueOrThrow({
      where: { eventId: event.evento_id },
    });
    expect(Buffer.from(saved.rawBody)).toEqual(raw);
    expect(saved.payload).toEqual(event);
    expect(await service.receive(event, raw)).toEqual({
      receiptId: receipt.receiptId,
      duplicate: true,
    });
    await receive({ ticket: event.ticket, evento_id: randomUUID() });
    expect(
      await prisma.accaWebhookJob.count({ where: { ticket: event.ticket } }),
    ).toBe(1);
    await worker().tick();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("POST", "chamados/1183/notas", {
      data: { nota: expect.stringContaining("Desfecho N1 informado: D3") },
    });
    expect(Object.keys(send.mock.calls[0]![2].data)).toEqual(["nota"]);
    expect((await readJob(job.id)).status).toBe("SUCCEEDED");
    const actions = (
      await prisma.accaWebhookAudit.findMany({ where: { jobId: job.id } })
    ).map((a) => a.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        "RECEIVED",
        "DUPLICATE_DELIVERY",
        "PROCESSING",
        "WRITING",
        "SUCCEEDED",
      ]),
    );
    await worker().tick();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("does not post to missing or unauthorized tickets", async () => {
    const { job } = await receive();
    lookup.mockRejectedValueOnce(new NotFoundException());
    await worker().tick();
    expect((await readJob(job.id)).status).toBe("NOT_FOUND");
    expect(send).not.toHaveBeenCalled();
  });

  it("retries failed SimHub lookups durably and succeeds in a replacement worker", async () => {
    const { job } = await receive({
      status: "falha_controladora",
      desfecho_n1: "D4",
    });
    lookup.mockRejectedValueOnce(
      new BadGatewayException("upstream unavailable"),
    );
    await worker().tick();
    const failed = await readJob(job.id);
    expect(failed.status).toBe("RETRY");
    expect(failed.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    expect(send).not.toHaveBeenCalled();
    await prisma.accaWebhookJob.update({
      where: { id: job.id },
      data: { nextAttemptAt: new Date(0) },
    });
    await worker().tick();
    expect((await readJob(job.id)).status).toBe("SUCCEEDED");
    expect(send.mock.calls[0]![2].data.nota).toContain(
      "Desfecho N1 informado: D4",
    );
  });

  it("quarantines ambiguous POST failures and never repeats the note after restart or redelivery", async () => {
    const { job, event, raw } = await receive();
    send.mockRejectedValueOnce(new Error("timeout with private session"));
    await worker().tick();
    expect((await readJob(job.id)).status).toBe("UNCERTAIN");
    await service.receive(event, raw);
    await worker().tick();
    expect(send).toHaveBeenCalledTimes(1);
    expect((await readJob(job.id)).lastError).toBe("NOTE_DELIVERY_UNCERTAIN");
  });

  it("recovers pending and expired read leases on bootstrap but quarantines interrupted writes", async () => {
    const pending = await receive();
    const reading = await receive();
    const writing = await receive();
    await prisma.accaWebhookJob.update({
      where: { id: reading.job.id },
      data: {
        status: "PROCESSING",
        leaseToken: randomUUID(),
        leaseUntil: new Date(0),
      },
    });
    await prisma.accaWebhookJob.update({
      where: { id: writing.job.id },
      data: {
        status: "WRITING",
        leaseToken: randomUUID(),
        leaseUntil: new Date(0),
      },
    });
    const replacement = worker();
    replacement.onApplicationBootstrap();
    for (let i = 0; i < 100; i++) {
      if ((await readJob(writing.job.id)).status === "UNCERTAIN") break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect((await readJob(pending.job.id)).status).toBe("SUCCEEDED");
    expect((await readJob(reading.job.id)).status).toBe("SUCCEEDED");
    expect((await readJob(writing.job.id)).status).toBe("UNCERTAIN");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("coordinates concurrent replicas without duplicate POSTs", async () => {
    const { job } = await receive();
    await Promise.all(Array.from({ length: 6 }, () => worker().tick()));
    expect(send).toHaveBeenCalledTimes(1);
    expect((await readJob(job.id)).status).toBe("SUCCEEDED");
  });

  it("quarantines a failed note POST and never replays it after restart or redelivery", async () => {
    const { job, event, raw } = await receive();
    send.mockRejectedValueOnce(
      new BadGatewayException("timeout after remote commit"),
    );
    await worker().tick();
    expect((await readJob(job.id)).status).toBe("UNCERTAIN");
    await service.receive(event, raw);
    await receive({ ticket: event.ticket, evento_id: randomUUID() });
    await worker().tick();
    expect(send).toHaveBeenCalledTimes(1);
    expect((await readJob(job.id)).lastError).toBe("NOTE_DELIVERY_UNCERTAIN");
  });

  it("quarantines a successful POST whose local success transaction failed", async () => {
    const { job } = await receive();
    const original = prisma.$transaction.bind(prisma);
    let failedCommit = false;
    const spy = jest.spyOn(prisma, "$transaction").mockImplementation(((
      fn: (tx: unknown) => Promise<unknown>,
    ) =>
      original(async (tx) => {
        const result = await fn(tx);
        const state = await tx.accaWebhookJob.findUnique({
          where: { id: job.id },
        });
        if (state?.status === "SUCCEEDED" && !failedCommit) {
          failedCommit = true;
          throw new Error("commit unavailable");
        }
        return result;
      })) as typeof prisma.$transaction);
    await worker().tick();
    spy.mockRestore();
    expect(failedCommit).toBe(true);
    expect((await readJob(job.id)).status).toBe("WRITING");
    await prisma.accaWebhookJob.update({
      where: { id: job.id },
      data: { leaseUntil: new Date(0) },
    });
    await worker().tick();
    expect((await readJob(job.id)).status).toBe("UNCERTAIN");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("prevents an expired reader from posting after another replica has taken over", async () => {
    const { job } = await receive();
    let started!: () => void;
    let release!: () => void;
    const lookupStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const lookupReleased = new Promise<void>((resolve) => {
      release = resolve;
    });
    lookup.mockImplementationOnce(async () => {
      started();
      await lookupReleased;
      return { id: 1183 };
    });
    const first = worker().tick();
    await lookupStarted;
    await prisma.accaWebhookJob.update({
      where: { id: job.id },
      data: { leaseUntil: new Date(0) },
    });
    await worker().tick();
    release();
    await first;
    expect(send).toHaveBeenCalledTimes(1);
    expect((await readJob(job.id)).status).toBe("SUCCEEDED");
  });

  it("stops retrying lookups after eight attempts", async () => {
    const { job } = await receive();
    await prisma.accaWebhookJob.update({
      where: { id: job.id },
      data: { attempts: 7 },
    });
    lookup.mockRejectedValue(new BadGatewayException());
    await worker().tick();
    expect((await readJob(job.id)).status).toBe("FAILED");
    expect(send).not.toHaveBeenCalled();
  });

  it("rolls back receipt and job together if auditing fails; never acknowledges unavailable persistence", async () => {
    const audit = jest.spyOn(prisma.accaWebhookAudit, "create");
    // Inject on the transaction client rather than bypassing PostgreSQL rollback.
    const transaction = prisma.$transaction.bind(prisma);
    const spy = jest.spyOn(prisma, "$transaction").mockImplementationOnce(((
      fn: (tx: unknown) => Promise<unknown>,
    ) =>
      transaction(async (tx) => {
        const broken = Object.create(tx);
        broken.accaWebhookAudit = {
          create: () => {
            throw new Error("audit unavailable");
          },
        };
        return fn(broken);
      })) as typeof prisma.$transaction);
    const ticket = `${prefix}-rollback`;
    await expect(receive({ ticket })).rejects.toMatchObject({ status: 503 });
    expect(await prisma.accaWebhookJob.count({ where: { ticket } })).toBe(0);
    expect(await prisma.accaWebhookEvent.count({ where: { ticket } })).toBe(0);
    spy.mockRestore();
    audit.mockRestore();
  });
});
