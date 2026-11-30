import "reflect-metadata";
import { ConfigService } from "@nestjs/config";
import { randomUUID } from "node:crypto";
import { PrismaService } from "../src/database/prisma.service";
import { WebhooksService } from "../src/webhooks/webhooks.module";
import { NotasService } from "../src/notas/notas.module";
import { ChamadosService } from "../src/chamados/chamados.module";
import { QueryCache } from "../src/simhub/simhub-query.module";
import { SimHubClient } from "../src/simhub/simhub.client";

describe("PostgreSQL concurrency and idempotency", () => {
  let prisma: PrismaService;
  const prefix = "test-" + randomUUID();
  beforeAll(async () => {
    const connection = process.env.TEST_DATABASE_URL;
    if (!connection || !new URL(connection).pathname.endsWith("_test"))
      throw new Error(
        "Use TEST_DATABASE_URL apontando para banco dedicado com nome terminado em _test",
      );
    prisma = new PrismaService(new ConfigService({ DATABASE_URL: connection }));
    await prisma.$connect();
  });
  afterAll(async () => {
    if (!prisma) return;
    await prisma.integrationEvent.deleteMany({
      where: { eventId: { startsWith: prefix } },
    });
    await prisma.noteOperation.deleteMany({
      where: { key: { startsWith: prefix } },
    });
    await prisma.$disconnect();
  });

  it("deduplicates concurrent webhook deliveries and rejects event ID collisions", async () => {
    const service = new WebhooksService(prisma);
    const event = {
      eventId: prefix + "-event",
      type: "n1.atualizado",
      ticketId: "1183",
      occurredAt: "2026-11-30T12:00:00Z",
    };
    const results = await Promise.all(
      Array.from({ length: 20 }, () => service.receive(event)),
    );
    expect(new Set(results.map((result) => result.receiptId)).size).toBe(1);
    expect(results.filter((result) => !result.duplicate)).toHaveLength(1);
    await expect(
      service.receive({ ...event, ticketId: "1184" }),
    ).rejects.toMatchObject({ status: 409 });
    expect(
      await prisma.integrationEvent.count({
        where: { eventId: event.eventId },
      }),
    ).toBe(1);
  });

  const chamados = {
    byTicket: jest.fn().mockResolvedValue({ id: 1183 }),
  } as unknown as ChamadosService;
  const cache = { clear: jest.fn() } as unknown as QueryCache;

  it("executes a note once under concurrency, caches success and rejects mismatched content", async () => {
    const call = jest.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return {};
    });
    const service = new NotasService(
      prisma,
      {
        request: call,
      } as unknown as SimHubClient,
      chamados,
      cache,
    );
    const key = prefix + "-note";
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () =>
        service.add("20260091481", { nota: "same note", idempotency_key: key }),
      ),
    );
    expect(call).toHaveBeenCalledTimes(1);
    expect(results.some((result) => result.status === "fulfilled")).toBe(true);
    expect(
      await service.add("20260091481", {
        nota: "same note",
        idempotency_key: key,
      }),
    ).toMatchObject({ duplicate: true });
    await expect(
      service.add("20260091481", { nota: "changed", idempotency_key: key }),
    ).rejects.toMatchObject({ status: 409 });
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("blocks replay after an uncertain delivery, including from another service instance", async () => {
    const call = jest.fn().mockRejectedValue(new Error("network timeout"));
    const service = new NotasService(
      prisma,
      {
        request: call,
      } as unknown as SimHubClient,
      chamados,
      cache,
    );
    const key = prefix + "-uncertain";
    await expect(
      service.add("20260091481", { nota: "note", idempotency_key: key }),
    ).rejects.toThrow("network timeout");
    const replacement = new NotasService(
      prisma,
      {
        request: call,
      } as unknown as SimHubClient,
      chamados,
      cache,
    );
    await expect(
      replacement.add("20260091481", { nota: "note", idempotency_key: key }),
    ).rejects.toMatchObject({ status: 409 });
    expect(call).toHaveBeenCalledTimes(1);
    expect(
      await prisma.noteOperation.findUnique({ where: { key } }),
    ).toMatchObject({ status: "UNCERTAIN" });
  });
});
