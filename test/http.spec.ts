import "reflect-metadata";
import { INestApplication, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { createHmac } from "node:crypto";
import request from "supertest";
import { configureApp } from "../src/config/configure-app";
import { PrismaService } from "../src/database/prisma.service";
import { SimHubClient } from "../src/simhub/simhub.client";

const key = "a".repeat(32);
const secret = "s".repeat(32);
const event = {
  eventId: "event-1",
  type: "n1.atualizado",
  ticketId: "1183",
  occurredAt: "2026-11-30T12:00:00Z",
};
const queryRaw = jest.fn().mockResolvedValue([{ result: 1 }]);
const eventCreate = jest.fn().mockResolvedValue({ id: "receipt-1" });
const noteCreate = jest.fn().mockResolvedValue({ id: "operation-1" });
const noteFind = jest.fn();
const noteUpdate = jest.fn().mockResolvedValue({});
const upstream = jest.fn();

describe("Real Nest HTTP stack (external dependencies replaced)", () => {
  let app: INestApplication;
  beforeAll(async () => {
    Object.assign(process.env, {
      SIMHUB_LOGIN: "login",
      SIMHUB_PASSWORD: "password",
      ACCA_API_KEY: key,
      ACCA_WEBHOOK_SECRET: secret,
      DATABASE_URL: "postgresql://test:test@localhost/test",
      SWAGGER_ENABLED: "true",
    });
    jest.spyOn(Logger.prototype, "warn").mockImplementation();
    const { AppModule } = await import("../src/app.module");
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue({
        $queryRaw: queryRaw,
        integrationEvent: {
          create: eventCreate,
          findUniqueOrThrow: jest.fn().mockResolvedValue({ id: "receipt-1" }),
        },
        noteOperation: {
          create: noteCreate,
          findUniqueOrThrow: noteFind,
          update: noteUpdate,
        },
      })
      .overrideProvider(SimHubClient)
      .useValue({ request: upstream })
      .compile();
    app = module.createNestApplication({ rawBody: true });
    configureApp(app);
    await app.init();
  });
  afterAll(async () => {
    await app?.close();
    jest.restoreAllMocks();
  });
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("exposes liveness without credentials and reports database unavailability", async () => {
    await request(app.getHttpServer())
      .get("/api/v1/health/live")
      .expect(200, { status: "ok" });
    queryRaw.mockRejectedValueOnce(new Error("postgresql://private-password"));
    const result = await request(app.getHttpServer())
      .get("/api/v1/health/ready")
      .expect(503);
    expect(JSON.stringify(result.body)).not.toContain("private-password");
  });

  it("requires API key before consulting SimHub", async () => {
    await request(app.getHttpServer()).get("/api/v1/chamados").expect(401);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("validates pagination and rejects unknown query fields", async () => {
    for (const query of [
      "page=0",
      "limit=101",
      "target=https://evil.example",
      "page=1.1",
    ]) {
      await request(app.getHttpServer())
        .get("/api/v1/chamados?" + query)
        .set("x-api-key", key)
        .expect(400);
    }
    expect(upstream).not.toHaveBeenCalled();
  });

  it("projects only allowed fields, including the Omada summary", async () => {
    upstream.mockResolvedValueOnce({
      data: [
        {
          id: 1183,
          ticket: "123",
          token: "private-token",
          senha: "private-password",
          omada_resumo: { gwOnline: 1, cookie: "private-cookie" },
        },
      ],
      total: 1,
      page: 1,
      limit: 20,
      totalPages: 1,
      access_token: "private-token",
    });
    const result = await request(app.getHttpServer())
      .get("/api/v1/chamados?page=1&limit=20")
      .set("x-api-key", key)
      .expect(200);
    expect(result.body.data).toEqual([
      { id: 1183, ticket: "123", omada_resumo: { gwOnline: 1 } },
    ]);
    expect(JSON.stringify(result.body)).not.toContain("private");
    expect(result.headers["set-cookie"]).toBeUndefined();
    expect(result.headers["x-request-id"]).toBeDefined();
  });

  it("maps school contacts without forwarding extra personal fields", async () => {
    upstream.mockResolvedValueOnce({
      data: [
        {
          inep: "00123456",
          pessoas: [
            {
              id: 1,
              nome: "Responsável",
              whatsapp: "number",
              observacao: "private",
            },
          ],
        },
      ],
      total: 1,
      page: 1,
      limit: 20,
      totalPages: 1,
    });
    const result = await request(app.getHttpServer())
      .get("/api/v1/contatos")
      .set("x-api-key", key)
      .expect(200);
    expect(result.body.data[0].inep).toBe("00123456");
    expect(JSON.stringify(result.body)).not.toContain("private");
    expect(upstream).toHaveBeenCalledWith("GET", "agenda-contatos", {
      params: { page: 1, limit: 20 },
    });
  });

  it("rejects unknown note fields and requires an idempotency key", async () => {
    await request(app.getHttpServer())
      .post("/api/v1/chamados/1183/notas")
      .set("x-api-key", key)
      .send({ nota: "text", senha: "private" })
      .expect(400);
    await request(app.getHttpServer())
      .post("/api/v1/chamados/1183/notas")
      .set("x-api-key", key)
      .send({ nota: "text" })
      .expect(400);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("adds a note using the supplied upstream contract and returns only a receipt", async () => {
    upstream.mockResolvedValueOnce({ token: "private" });
    const result = await request(app.getHttpServer())
      .post("/api/v1/chamados/1183/notas")
      .set("x-api-key", key)
      .set("idempotency-key", "note-key-001")
      .send({ nota: "text" })
      .expect(201);
    expect(result.body).toEqual({
      operationId: "operation-1",
      status: "SUCCEEDED",
      duplicate: false,
    });
    expect(upstream).toHaveBeenCalledWith("POST", "chamados/1183/notas", {
      data: { nota: "text" },
    });
  });

  it("keeps ambiguous note outcomes blocked", async () => {
    upstream.mockRejectedValueOnce(new Error("private remote error"));
    await request(app.getHttpServer())
      .post("/api/v1/chamados/1183/notas")
      .set("x-api-key", key)
      .set("idempotency-key", "note-key-002")
      .send({ nota: "text" })
      .expect(500);
    expect(noteUpdate).toHaveBeenCalledWith({
      where: { id: "operation-1" },
      data: { status: "UNCERTAIN" },
    });
    noteCreate.mockRejectedValueOnce({ code: "P2002" });
    noteFind.mockResolvedValueOnce({ requestHash: "different" });
    await request(app.getHttpServer())
      .post("/api/v1/chamados/1183/notas")
      .set("x-api-key", key)
      .set("idempotency-key", "note-key-002")
      .send({ nota: "text" })
      .expect(409);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  function signed(
    body: object,
    timestamp = String(Math.floor(Date.now() / 1000)),
    signatureBody?: string,
  ) {
    const raw = JSON.stringify(body);
    const digest = createHmac("sha256", secret)
      .update(timestamp + ".")
      .update(signatureBody ?? raw)
      .digest("hex");
    return request(app.getHttpServer())
      .post("/api/v1/webhooks/acca")
      .set("x-api-key", key)
      .set("content-type", "application/json")
      .set("x-acca-timestamp", timestamp)
      .set("x-acca-signature", "sha256=" + digest)
      .send(raw);
  }

  it("authenticates exact raw webhook bytes before persisting", async () => {
    const result = await signed(event).expect(202);
    expect(result.body).toEqual({
      receiptId: "receipt-1",
      status: "RECEIVED",
      duplicate: false,
    });
    expect(eventCreate).toHaveBeenCalledTimes(1);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("rejects tampered or expired webhooks", async () => {
    await signed(event, undefined, "{}").expect(401);
    await signed(event, String(Math.floor(Date.now() / 1000) - 301)).expect(
      401,
    );
    expect(eventCreate).not.toHaveBeenCalled();
  });

  it("rejects unknown payload fields and large bodies", async () => {
    await signed({ ...event, password: "private" }).expect(400);
    await signed({ ...event, type: "x".repeat(70000) }).expect(413);
    expect(eventCreate).not.toHaveBeenCalled();
  });

  it("publishes the secured API contract in Swagger", async () => {
    const result = await request(app.getHttpServer())
      .get("/api/docs-json")
      .expect(200);
    expect(result.body.paths["/api/v1/chamados"].get.security).toEqual([
      { "acca-key": [] },
    ]);
    expect(JSON.stringify(result.body)).not.toContain("private-password");
  });
});
