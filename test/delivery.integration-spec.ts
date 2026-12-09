import "reflect-metadata";
import { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import request from "supertest";
import { configureApp } from "../src/config/configure-app";
import { SimHubClient } from "../src/simhub/simhub.client";
import { PrismaService } from "../src/database/prisma.service";
import { AccaWebhookWorker } from "../src/webhooks/webhook.worker";
import { accaEvent } from "./acca.fixture";

describe("Delivery HTTP contracts with real PostgreSQL", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const key = "delivery-key-".repeat(4);
  const secret = "delivery-hmac-".repeat(4);
  const ticket = `delivery-${randomUUID()}`;
  beforeAll(async () => {
    const url = process.env.TEST_DATABASE_URL;
    if (!url || !new URL(url).pathname.endsWith("_test"))
      throw new Error("Banco dedicado terminado em _test obrigatório");
    Object.assign(process.env, {
      SIMHUB_LOGIN: "offline",
      SIMHUB_PASSWORD: "offline",
      DATABASE_URL: url,
      ACCA_API_KEY: key,
      ACCA_WEBHOOK_SECRET: secret,
      SWAGGER_ENABLED: "true",
      ACCA_N1_ALLOWED_TICKETS: "",
      RATE_LIMIT_PER_MINUTE: "2",
    });
    const { AppModule } = await import("../src/app.module");
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SimHubClient)
      .useValue({
        assertAvailable: jest.fn(),
        request: jest.fn().mockResolvedValue({
          data: [],
          total: 0,
          page: 1,
          limit: 20,
          totalPages: 0,
        }),
      })
      .overrideProvider(AccaWebhookWorker)
      .useValue({})
      .compile();
    app = module.createNestApplication({ logger: false, rawBody: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    await prisma.rateLimitBucket.deleteMany();
  });
  afterAll(async () => {
    if (prisma) {
      await prisma.accaWebhookAudit.deleteMany({ where: { job: { ticket } } });
      await prisma.accaWebhookEvent.deleteMany({ where: { ticket } });
      await prisma.accaWebhookJob.deleteMany({ where: { ticket } });
      await prisma.rateLimitBucket.deleteMany();
    }
    await app?.close();
  });
  it("authenticates before consuming quota, enforces quota over HTTP, and exempts probes", async () => {
    const server = app.getHttpServer();
    await request(server).get("/api/v1/chamados").expect(401);
    expect(await prisma.rateLimitBucket.count()).toBe(0);
    await request(server)
      .get("/api/v1/chamados")
      .set("X-API-Key", key)
      .expect(200);
    await request(server)
      .get("/api/v1/chamados")
      .set("X-API-Key", key)
      .expect(200);
    const denied = await request(server)
      .get("/api/v1/chamados")
      .set("X-API-Key", key)
      .expect(429);
    expect(Number(denied.headers["retry-after"])).toBeGreaterThan(0);
    expect(denied.body.requestId).toBe(denied.headers["x-request-id"]);
    await request(server)
      .get("/api/v1/health/ready")
      .set("X-API-Key", key)
      .expect(200, { status: "ok" });
    await request(server).get("/api/v1/health/live").expect(401);
  });
  it("serves /docs and the same OpenAPI as the external artifact without consuming quota", async () => {
    await request(app.getHttpServer())
      .get("/docs/")
      .set("X-API-Key", key)
      .expect(200);
    const result = await request(app.getHttpServer())
      .get("/openapi.json")
      .set("X-API-Key", key)
      .expect(200);
    expect(result.body).toEqual(
      JSON.parse(readFileSync("openapi.json", "utf8")),
    );
    await request(app.getHttpServer())
      .get("/docs/swagger-ui-init.js")
      .expect(401);
  });
  it("accepts signed finalization and duplicate durably despite exhausted business quota", async () => {
    const event = { ...accaEvent, ticket, evento_id: randomUUID() };
    const raw = JSON.stringify(event);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature =
      "v1=" +
      createHmac("sha256", secret)
        .update(timestamp + ".")
        .update(raw)
        .digest("hex");
    const send = () =>
      request(app.getHttpServer())
        .post("/api/v1/webhooks/acca")
        .set("X-API-Key", key)
        .set("Content-Type", "application/json")
        .set("X-Acca-Timestamp", timestamp)
        .set("X-Acca-Signature", signature)
        .set("X-Acca-Delivery", event.evento_id)
        .set("X-Acca-Event", event.evento)
        .set("X-Acca-Attempt", "1")
        .send(raw);
    const first = await send().expect(200);
    const second = await send().expect(200);
    expect(first.body.duplicate).toBe(false);
    expect(second.body).toEqual({
      receiptId: first.body.receiptId,
      duplicate: true,
    });
    expect(await prisma.accaWebhookJob.count({ where: { ticket } })).toBe(1);
    expect(await prisma.accaWebhookEvent.count({ where: { ticket } })).toBe(1);
  });
});
