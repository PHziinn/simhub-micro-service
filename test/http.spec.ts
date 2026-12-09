import "reflect-metadata";
import {
  BadGatewayException,
  INestApplication,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { createHmac } from "node:crypto";
import request from "supertest";
import { configureApp } from "../src/config/configure-app";
import { PrismaService } from "../src/database/prisma.service";
import { SimHubClient } from "../src/simhub/simhub.client";
import { QueryCache } from "../src/simhub/simhub-query.module";
import { AccaWebhookWorker } from "../src/webhooks/webhook.worker";
import { RateLimitGuard } from "../src/auth/rate-limit.guard";
import { accaEvent } from "./acca.fixture";

const key = "a".repeat(32);
const secret = "s".repeat(32);
const event = accaEvent;
const queryRaw = jest.fn().mockResolvedValue([{ result: 1 }]);
const eventCreate = jest.fn().mockResolvedValue({ id: "receipt-1" });
const noteCreate = jest.fn().mockResolvedValue({ id: "operation-1" });
const noteFind = jest.fn();
const noteUpdate = jest.fn().mockResolvedValue({});
const upstream = jest.fn();
const assertAvailable = jest.fn();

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
      ACCA_N1_ALLOWED_TICKETS: "",
      SIMHUB_CHAMADOS_FILTER_MAP: "{}",
    });
    jest.spyOn(Logger.prototype, "warn").mockImplementation();
    const { AppModule } = await import("../src/app.module");
    const eventDb = {
      accaWebhookEvent: {
        create: eventCreate,
        findUnique: jest.fn().mockResolvedValue(null),
      },
      accaWebhookJob: { upsert: jest.fn().mockResolvedValue({ id: "job-1" }) },
      accaWebhookAudit: { create: jest.fn().mockResolvedValue({}) },
    };
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue({
        $queryRaw: queryRaw,
        ...eventDb,
        $transaction: (fn: (tx: unknown) => unknown) => fn(eventDb),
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
      .useValue({ request: upstream, assertAvailable })
      .overrideProvider(AccaWebhookWorker)
      .useValue({})
      .overrideProvider(RateLimitGuard)
      .useValue({ canActivate: () => true })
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
    upstream.mockReset();
    assertAvailable.mockReset();
    app.get(QueryCache).clear();
  });

  it("protects health and reports database unavailability", async () => {
    await request(app.getHttpServer()).get("/api/v1/health").expect(401);
    await request(app.getHttpServer())
      .get("/api/v1/health")
      .set("x-api-key", key)
      .expect(200, { status: "ok" });
    await request(app.getHttpServer()).get("/api/v1/health/live").expect(401);
    await request(app.getHttpServer())
      .get("/api/v1/health/live")
      .set("x-api-key", key)
      .expect(200, { status: "ok" });
    queryRaw.mockRejectedValueOnce(new Error("postgresql://private-password"));
    const result = await request(app.getHttpServer())
      .get("/api/v1/health/ready")
      .set("x-api-key", key)
      .expect(503);
    expect(JSON.stringify(result.body)).not.toContain("private-password");
  });

  it("requires API key before consulting SimHub", async () => {
    await request(app.getHttpServer()).get("/api/v1/chamados").expect(401);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("serves the local copy during an upstream outage and rejects expired snapshots", async () => {
    upstream.mockResolvedValueOnce(
      paged([{ ticket: "A", status_eace: "Em_analise" }]),
    );
    await request(app.getHttpServer())
      .get("/api/v1/chamados")
      .set("x-api-key", key)
      .expect(200);
    upstream.mockRejectedValue(
      new ServiceUnavailableException({ retryAfter: 30 }),
    );
    assertAvailable.mockImplementation(() => {
      throw new ServiceUnavailableException();
    });
    const initialTime = Date.now();
    const clock = jest.spyOn(Date, "now").mockReturnValue(initialTime + 60001);
    try {
      await app.get(QueryCache).tick();
      await request(app.getHttpServer())
        .get("/api/v1/chamados?ticket=A")
        .set("x-api-key", key)
        .expect(200);
      await request(app.getHttpServer())
        .get("/api/v1/chamados/A")
        .set("x-api-key", key)
        .expect(200);
      await request(app.getHttpServer())
        .get("/api/v1/health/ready")
        .set("x-api-key", key)
        .expect(200);
      expect(upstream).toHaveBeenCalledTimes(2);
      clock.mockReturnValue(initialTime + 300001);
      await request(app.getHttpServer())
        .get("/api/v1/health/ready")
        .set("x-api-key", key)
        .expect(503);
      await request(app.getHttpServer())
        .get("/api/v1/chamados")
        .set("x-api-key", key)
        .expect(503);
    } finally {
      clock.mockRestore();
    }
  });

  it("serves bursts across filters, tickets, Omada and contacts from two shared copies", async () => {
    upstream
      .mockResolvedValueOnce(
        paged([
          { ticket: "A", escola_inep: "00123456", status_eace: "Em_analise" },
        ]),
      )
      .mockResolvedValueOnce(paged([{ inep: "00123456", pessoas: [] }]));
    await request(app.getHttpServer())
      .get("/api/v1/chamados")
      .set("x-api-key", key)
      .expect(200);
    await request(app.getHttpServer())
      .get("/api/v1/contatos")
      .set("x-api-key", key)
      .expect(200);
    upstream.mockRejectedValue(new BadGatewayException());
    const paths = [
      "chamados?ticket=A",
      "chamados?inep=00123456",
      "chamados?status=Aberto",
      "chamados/A",
      "chamados/A/omada",
      "contatos?page=2",
      "contatos/00123456",
    ];
    await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        request(app.getHttpServer())
          .get("/api/v1/" + paths[i % paths.length])
          .set("x-api-key", key)
          .expect(200),
      ),
    );
    expect(upstream).toHaveBeenCalledTimes(2);
    const clock = jest.spyOn(Date, "now").mockReturnValue(Date.now() + 60001);
    try {
      upstream.mockResolvedValue(paged([]));
      await app.get(QueryCache).tick();
      await request(app.getHttpServer())
        .get("/api/v1/contatos/00123456")
        .set("x-api-key", key)
        .expect(404);
    } finally {
      clock.mockRestore();
    }
  });

  it("reports upstream cooldown in readiness while liveness stays healthy", async () => {
    assertAvailable.mockImplementation(() => {
      throw new ServiceUnavailableException({ retryAfter: 27 });
    });
    await request(app.getHttpServer())
      .get("/api/v1/health/ready")
      .set("x-api-key", key)
      .expect("Retry-After", "27")
      .expect(503);
    await request(app.getHttpServer())
      .get("/api/v1/health/live")
      .set("x-api-key", key)
      .expect(200);
    expect(upstream).not.toHaveBeenCalled();
  });

  it.each([
    "/api/v1/chamados",
    "/api/v1/chamados/T-21",
    "/api/v1/contatos/00123456",
    "/docs",
    "/openapi.json",
  ])(
    "prevents shared caching of unauthorized responses at %s",
    async (path) => {
      const result = await request(app.getHttpServer()).get(path).expect(401);
      expect(result.headers["cache-control"]).toBe("no-store");
      expect(result.headers["cloudflare-cdn-cache-control"]).toBe("no-store");
    },
  );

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
          escola_inep: "00123456",
          status_eace: "Em_analise",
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
      {
        id: 1183,
        ticket: "123",
        escola_inep: "00123456",
        status_eace: "Em_analise",
        omada_resumo: { gwOnline: 1 },
      },
    ]);
    expect(JSON.stringify(result.body)).not.toContain("private");
    expect(result.headers["set-cookie"]).toBeUndefined();
    expect(result.headers["x-request-id"]).toBeDefined();
    expect(result.headers["cache-control"]).toBe("no-store");
    expect(result.headers["cloudflare-cdn-cache-control"]).toBe("no-store");
  });

  it("maps school contacts without forwarding extra personal fields", async () => {
    upstream.mockResolvedValueOnce({
      data: [{ ticket: "123", escola_inep: "00123456" }],
      total: 1,
      page: 1,
      limit: 20,
      totalPages: 1,
    });
    upstream.mockResolvedValueOnce({
      data: [
        {
          inep: "00123456",
          pessoas: [
            {
              id: 1,
              nome: "Responsável",
              whatsapp: "number",
              observacao: "Contato preferencial",
              senha: "private",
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
    expect(result.headers["cache-control"]).toBe("no-store");
    expect(result.headers["cloudflare-cdn-cache-control"]).toBe("no-store");
    expect(result.body.data[0].pessoas[0].observacao).toBe(
      "Contato preferencial",
    );
    expect(result.body.data[0].pessoas[0].whatsapp).toBeNull();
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

  function paged(data: object[], page = 1, total = data.length) {
    return { data, total, page, limit: 20, totalPages: Math.ceil(total / 20) };
  }

  it.each([
    "/api/v1/chamados/T-21",
    "/api/v1/chamados/T-21/omada",
    "/api/v1/contatos/00123456",
    "/api/v1/contatos",
    "/api/docs",
    "/api/docs-json",
    "/api/docs-yaml",
    "/docs",
    "/docs/swagger-ui-init.js",
    "/openapi.json",
  ])("requires API key for %s", async (path) => {
    await request(app.getHttpServer()).get(path).expect(401);
    await request(app.getHttpServer())
      .get(path)
      .set("x-api-key", "invalid")
      .expect(401);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("serves an authorized Omada snapshot and recomputes freshness on cache hits", async () => {
    let time = Date.parse("2026-11-30T15:00:00Z");
    const clock = jest.spyOn(Date, "now").mockImplementation(() => time);
    const config = app.get(ConfigService);
    const maxAge = config.get("OMADA_STATUS_MAX_AGE_MS");
    config.set("OMADA_STATUS_MAX_AGE_MS", 1000);
    upstream.mockResolvedValue(
      paged([
        {
          ticket: "T-21",
          escola_inep: "00123456",
          status_omada: "Nao_Normalizado",
          status_geral: "Conectada",
          sincronizado_em: "2026-11-30T15:00:00Z",
          omada_resumo: {
            gwOnline: 0,
            gwTotal: 1,
            apOnline: 0,
            apTotal: 1,
            swOnline: 0,
            swTotal: 0,
            token: "private",
          },
          senha: "private",
        },
      ]),
    );
    try {
      const first = await request(app.getHttpServer())
        .get("/api/v1/chamados/T-21/omada")
        .set("x-api-key", key)
        .expect(200);
      expect(first.body).toEqual({
        ticket: "T-21",
        inep: "00123456",
        status_omada: "Nao_Normalizado",
        status_geral: "Conectada",
        equipment_status: "OFFLINE",
        omada_resumo: {
          gwOnline: 0,
          gwTotal: 1,
          apOnline: 0,
          apTotal: 1,
          swOnline: 0,
          swTotal: 0,
        },
        stale: false,
        source_updated_at: "2026-11-30T15:00:00.000Z",
        consulted_at: "2026-11-30T15:00:00.000Z",
      });
      expect(first.headers["cache-control"]).toBe("no-store");
      time += 1001;
      const second = await request(app.getHttpServer())
        .get("/api/v1/chamados/T-21/omada")
        .set("x-api-key", key)
        .expect(200);
      expect(second.body).toMatchObject({
        stale: true,
        equipment_status: "UNKNOWN",
        consulted_at: "2026-11-30T15:00:01.001Z",
      });
      expect(upstream).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
      config.set("OMADA_STATUS_MAX_AGE_MS", maxAge);
    }
  });

  it.each(["MISSING"])(
    "returns 404 for Omada ticket %s outside the authorized result",
    async (ticket) => {
      upstream.mockResolvedValue(
        paged([{ ticket: "OTHER", escola_inep: "87654321" }]),
      );
      await request(app.getHttpServer())
        .get(`/api/v1/chamados/${ticket}/omada`)
        .set("x-api-key", key)
        .expect(404);
    },
  );

  it.each([
    new BadGatewayException("private"),
    new ServiceUnavailableException("private"),
  ])(
    "does not classify SimHub failure %s as OFFLINE and backs off before retrying",
    async (error) => {
      upstream.mockRejectedValue(error);
      for (let attempt = 0; attempt < 2; attempt++) {
        const result = await request(app.getHttpServer())
          .get("/api/v1/chamados/T-21/omada")
          .set("x-api-key", key)
          .expect(attempt === 0 ? error.getStatus() : 503);
        expect(result.body.equipment_status).toBeUndefined();
        expect(JSON.stringify(result.body)).not.toContain("private");
      }
      expect(upstream).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    "inep=123",
    "inep[]=00123456",
    "analista_id=-1",
    "ticket=",
    "status=",
    "ticket[]=T1",
  ])("validates filter %s", async (query) => {
    await request(app.getHttpServer())
      .get("/api/v1/chamados?" + query)
      .set("x-api-key", key)
      .expect(400);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("paginates after authorization and exact AND filters, scanning all upstream pages", async () => {
    const first = Array.from({ length: 20 }, (_, index) => ({
      ticket: `T-${index}`,
      escola_inep: "87654321",
      analista_id: 7,
      status_geral: "Aberto",
      status_eace: "Em_analise",
    }));
    first[1] = {
      ticket: "T-21",
      escola_inep: "00123456",
      analista_id: 7,
      status_geral: "Fechado",
      status_eace: "Em_analise",
    };
    const second = [
      {
        id: 1,
        ticket: "T-21",
        status_eace: "Em_analise",
        escola_inep: "00123456",
        analista_id: 7,
        status_geral: "Aberto",
      },
      {
        id: 2,
        ticket: "T-21",
        status_eace: "Em_analise",
        escola_inep: "00123456",
        analista_id: 7,
        status_geral: "Aberto",
      },
      {
        id: 3,
        ticket: "T-21",
        escola_inep: "12345678",
        analista_id: 7,
        status_geral: "Aberto",
      },
      {
        id: 4,
        ticket: "T-21",
        escola_inep: "00123456",
        analista_id: 8,
        status_geral: "Aberto",
      },
    ];
    upstream
      .mockResolvedValueOnce(paged(first, 1, 24))
      .mockResolvedValueOnce(paged(second, 2, 24));
    const result = await request(app.getHttpServer())
      .get(
        "/api/v1/chamados?inep=00123456&analista_id=7&ticket=T-21&status=Aberto&page=2&limit=1",
      )
      .set("x-api-key", key)
      .expect(200);
    expect(result.body).toMatchObject({
      data: [{ id: 2 }],
      total: 2,
      page: 2,
      limit: 1,
      totalPages: 2,
    });
    expect(result.body.data).toHaveLength(1);
    expect(upstream.mock.calls).toEqual([
      ["GET", "chamados", { params: { page: 1, limit: 20 } }],
      ["GET", "chamados", { params: { page: 2, limit: 20 } }],
    ]);
  });

  it("lists only exact Em_analise statuses before pagination and totals", async () => {
    upstream.mockResolvedValue(
      paged([
        { ticket: "CLOSED", status_eace: "Concluido" },
        { ticket: "A", status_eace: "Em_analise" },
        { ticket: "MISSING" },
        { ticket: "NULL", status_eace: null },
        { ticket: "CASE", status_eace: "em_analise" },
        { ticket: "SPACE", status_eace: "Em_analise " },
        { ticket: "B", status_eace: "Em_analise" },
      ]),
    );
    const result = await request(app.getHttpServer())
      .get("/api/v1/chamados?page=2&limit=1")
      .set("x-api-key", key)
      .expect(200);
    expect(result.body).toMatchObject({
      data: [{ ticket: "B", status_eace: "Em_analise" }],
      total: 2,
      page: 2,
      limit: 1,
      totalPages: 2,
    });
    expect(result.body.data).toHaveLength(1);
    const filtered = await request(app.getHttpServer())
      .get("/api/v1/chamados?ticket=CLOSED")
      .set("x-api-key", key)
      .expect(200);
    expect(filtered.body).toMatchObject({ data: [], total: 0, totalPages: 0 });
    await request(app.getHttpServer())
      .get("/api/v1/chamados/CLOSED")
      .set("x-api-key", key)
      .expect(200);
  });

  it("finds by ticket on subsequent pages without confusing the internal id", async () => {
    upstream
      .mockResolvedValueOnce(
        paged(
          Array.from({ length: 20 }, (_, id) => ({
            id: id + 1,
            ticket: `OTHER-${id}`,
            escola_inep: "00123456",
          })),
          1,
          21,
        ),
      )
      .mockResolvedValueOnce(
        paged(
          [
            {
              id: 999,
              ticket: "T-21",
              escola_inep: "00123456",
              ultima_nota_texto: "Retorno",
              tem_whatsapp: true,
              sincronizado_em: "2026-11-30T10:00:00Z",
              senha: "private",
            },
          ],
          2,
          21,
        ),
      );
    const result = await request(app.getHttpServer())
      .get("/api/v1/chamados/T-21")
      .set("x-api-key", key)
      .expect(200);
    expect(result.body).toMatchObject({
      id: 999,
      ticket: "T-21",
      ultima_nota_texto: "Retorno",
      tem_whatsapp: true,
      sincronizado_em: "2026-11-30T10:00:00Z",
    });
    expect(JSON.stringify(result.body)).not.toContain("private");
  });

  it("returns SimHub tickets from any school without an INEP list", async () => {
    upstream.mockResolvedValue(
      paged([
        {
          id: 1,
          ticket: "AVAILABLE",
          escola_inep: "87654321",
          status_eace: "Em_analise",
        },
      ]),
    );
    const result = await request(app.getHttpServer())
      .get("/api/v1/chamados")
      .set("x-api-key", key)
      .expect(200);
    expect(result.body).toMatchObject({
      total: 1,
      data: [{ ticket: "AVAILABLE", escola_inep: "87654321" }],
    });
    await request(app.getHttpServer())
      .get("/api/v1/chamados/AVAILABLE")
      .set("x-api-key", key)
      .expect(200);
    const filtered = await request(app.getHttpServer())
      .get("/api/v1/chamados?inep=87654321")
      .set("x-api-key", key)
      .expect(200);
    expect(filtered.body.total).toBe(1);
  });

  it("joins contatos to authorized chamados and preserves people order across pages", async () => {
    upstream
      .mockResolvedValueOnce(paged([{ ticket: "A", escola_inep: "00123456" }]))
      .mockResolvedValueOnce(
        paged(
          Array.from({ length: 20 }, () => ({ inep: "87654321", pessoas: [] })),
          1,
          21,
        ),
      )
      .mockResolvedValueOnce(
        paged(
          [
            {
              inep: "00123456",
              escola: "Escola",
              pessoas: [
                {
                  id: 2,
                  ordem: 20,
                  nome: "Segundo",
                  whatsapp: "(11) 99999-9999",
                  observacao: "Horário comercial",
                  token: "private",
                },
                {
                  id: 1,
                  ordem: 10,
                  nome: "Primeiro",
                  whatsapp: "+1 213 373 4253",
                },
                { id: 3, ordem: 30, whatsapp: "inválido" },
              ],
            },
          ],
          2,
          21,
        ),
      );
    const result = await request(app.getHttpServer())
      .get("/api/v1/contatos/00123456")
      .set("x-api-key", key)
      .expect(200);
    expect(result.body.pessoas.map((p: { id: number }) => p.id)).toEqual([
      2, 1, 3,
    ]);
    expect(
      result.body.pessoas.map((p: { whatsapp: string | null }) => p.whatsapp),
    ).toEqual(["+5511999999999", "+12133734253", null]);
    expect(result.body.pessoas[0].observacao).toBe("Horário comercial");
    expect(JSON.stringify(result.body)).not.toContain("private");
    expect(upstream).toHaveBeenNthCalledWith(3, "GET", "agenda-contatos", {
      params: { page: 2, limit: 20 },
    });
  });

  it("does not consult agenda for a school without an authorized chamado", async () => {
    upstream.mockResolvedValueOnce(
      paged([{ ticket: "X", escola_inep: "87654321" }]),
    );
    await request(app.getHttpServer())
      .get("/api/v1/contatos/00123456")
      .set("x-api-key", key)
      .expect(404);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it("shares one snapshot across pages and applies filters locally", async () => {
    upstream.mockResolvedValue(
      paged([{ ticket: "A", escola_inep: "00123456" }]),
    );
    for (let i = 0; i < 2; i++)
      await request(app.getHttpServer())
        .get("/api/v1/chamados")
        .set("x-api-key", key)
        .expect(200);
    expect(upstream).toHaveBeenCalledTimes(1);
    const secondPage = await request(app.getHttpServer())
      .get("/api/v1/chamados?page=2")
      .set("x-api-key", key)
      .expect(200);
    expect(secondPage.body).toMatchObject({ page: 2, data: [] });
    expect(upstream).toHaveBeenCalledTimes(1);
    await request(app.getHttpServer())
      .get("/api/v1/chamados?ticket=B")
      .set("x-api-key", key)
      .expect(200);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it("does not publish partial scans and accepts a complete scan after reset", async () => {
    upstream
      .mockResolvedValueOnce(
        paged(
          Array.from({ length: 20 }, () => ({
            ticket: "A",
            escola_inep: "00123456",
          })),
          1,
          21,
        ),
      )
      .mockRejectedValueOnce(new Error("private upstream error"));
    const result = await request(app.getHttpServer())
      .get("/api/v1/chamados")
      .set("x-api-key", key)
      .expect(500);
    expect(result.body.data).toBeUndefined();
    expect(JSON.stringify(result.body)).not.toContain("private");
    await request(app.getHttpServer())
      .get("/api/v1/chamados")
      .set("x-api-key", key)
      .expect(503);
    expect(upstream).toHaveBeenCalledTimes(2);
    app.get(QueryCache).clear();
    upstream.mockResolvedValueOnce(paged([]));
    await request(app.getHttpServer())
      .get("/api/v1/chamados")
      .set("x-api-key", key)
      .expect(200);
    expect(upstream).toHaveBeenCalledTimes(3);
  });

  it.each([
    { data: [], total: 1, page: 1, limit: 20, totalPages: 1 },
    { data: [], total: 0, page: 0, limit: 20, totalPages: 0 },
    { data: [], total: 0, page: 1, limit: 0, totalPages: 0 },
    { data: [], total: -1, page: 1, limit: 20, totalPages: 0 },
  ])("rejects inconsistent upstream pagination %#", async (response) => {
    upstream.mockResolvedValueOnce(response);
    await request(app.getHttpServer())
      .get("/api/v1/chamados")
      .set("x-api-key", key)
      .expect(502);
  });

  it("adds a note using the supplied upstream contract and returns only a receipt", async () => {
    upstream.mockResolvedValueOnce(
      paged([{ id: 1183, ticket: "20260091481", escola_inep: "00123456" }]),
    );
    upstream.mockResolvedValueOnce({ token: "private" });
    const result = await request(app.getHttpServer())
      .post("/api/v1/chamados/20260091481/notas")
      .set("x-api-key", key)
      .send({ nota: "text", idempotency_key: "note-key-001" })
      .expect(201);
    expect(result.body).toEqual({
      operationId: "operation-1",
      status: "SUCCEEDED",
      duplicate: false,
    });
    expect(upstream).toHaveBeenCalledWith("POST", "chamados/1183/notas", {
      data: { nota: "text" },
    });
    expect(upstream).toHaveBeenCalledTimes(2);
    expect(noteCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        ticketId: "20260091481",
        key: "note-key-001",
      }),
    });
  });

  it("keeps ambiguous note outcomes blocked", async () => {
    upstream.mockResolvedValueOnce(
      paged([{ id: 1183, ticket: "20260091481", escola_inep: "00123456" }]),
    );
    upstream.mockRejectedValueOnce(new Error("private remote error"));
    await request(app.getHttpServer())
      .post("/api/v1/chamados/20260091481/notas")
      .set("x-api-key", key)
      .send({ nota: "text", idempotency_key: "note-key-002" })
      .expect(500);
    expect(noteUpdate).toHaveBeenCalledWith({
      where: { id: "operation-1" },
      data: { status: "UNCERTAIN" },
    });
    noteCreate.mockRejectedValueOnce({ code: "P2002" });
    noteFind.mockResolvedValueOnce({ requestHash: "different" });
    await request(app.getHttpServer())
      .post("/api/v1/chamados/20260091481/notas")
      .set("x-api-key", key)
      .send({ nota: "text", idempotency_key: "note-key-002" })
      .expect(409);
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it.each([undefined, "wrong-key"])(
    "requires API key for notes (%s)",
    async (apiKey) => {
      const req = request(app.getHttpServer()).post(
        "/api/v1/chamados/20260091481/notas",
      );
      if (apiKey) req.set("x-api-key", apiKey);
      await req.send({ nota: "text", idempotency_key: "unique" }).expect(401);
      expect(upstream).not.toHaveBeenCalled();
      expect(noteCreate).not.toHaveBeenCalled();
    },
  );

  it.each([
    { nota: "", idempotency_key: "unique" },
    { nota: " \n\t", idempotency_key: "unique" },
    { nota: "x".repeat(10001), idempotency_key: "unique" },
    { nota: 12, idempotency_key: "unique" },
    { nota: "text", idempotency_key: "" },
    { nota: "text", idempotency_key: "x".repeat(129) },
    { nota: "text", idempotency_key: null },
    { nota: "text", idempotency_key: "unique", status: "Fechado" },
    { nota: "text", idempotency_key: "unique", prioridade: "Alta" },
    { nota: "text", idempotency_key: "unique", analista_id: 1 },
  ])("rejects invalid note payload %# before side effects", async (body) => {
    await request(app.getHttpServer())
      .post("/api/v1/chamados/20260091481/notas")
      .set("x-api-key", key)
      .send(body)
      .expect(400);
    expect(upstream).not.toHaveBeenCalled();
    expect(noteCreate).not.toHaveBeenCalled();
  });

  it.each(["MISSING"])("blocks note to %s ticket", async (ticket) => {
    upstream.mockResolvedValueOnce(
      paged([{ id: 1183, ticket: "OTHER", escola_inep: "87654321" }]),
    );
    await request(app.getHttpServer())
      .post(`/api/v1/chamados/${ticket}/notas`)
      .set("x-api-key", key)
      .send({ nota: "text", idempotency_key: "unique" })
      .expect(404);
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(upstream.mock.calls[0]?.[0]).toBe("GET");
    expect(noteCreate).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    null,
    0,
    -1,
    1.5,
    Number.MAX_SAFE_INTEGER + 1,
    "../1183",
    "1183/notas",
  ])("blocks invalid internal ID %s", async (id) => {
    upstream.mockResolvedValueOnce(
      paged([{ id, ticket: "20260091481", escola_inep: "00123456" }]),
    );
    await request(app.getHttpServer())
      .post("/api/v1/chamados/20260091481/notas")
      .set("x-api-key", key)
      .send({ nota: "text", idempotency_key: "unique" })
      .expect(502);
    expect(noteCreate).not.toHaveBeenCalled();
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
      .set("x-acca-event", event.evento)
      .set("x-acca-delivery", event.evento_id)
      .set("x-acca-attempt", "1")
      .set("x-acca-signature", "v1=" + digest)
      .send(raw);
  }

  it("authenticates exact raw webhook bytes before persisting", async () => {
    const result = await signed(event).expect(200);
    expect(result.body).toEqual({
      receiptId: "receipt-1",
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

  it("accepts a matching v1 signature during rotation", async () => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const digest = createHmac("sha256", secret)
      .update(timestamp + ".")
      .update(JSON.stringify(event))
      .digest("hex");
    await signed(event, timestamp)
      .set("x-acca-signature", `v1=${"0".repeat(64)}, v1=${digest}`)
      .expect(200);
  });

  it("authenticates noncanonical original bytes without reserializing JSON", async () => {
    const raw = "\n" + JSON.stringify(event, null, 2) + "\n";
    const timestamp = String(Math.floor(Date.now() / 1000));
    const digest = createHmac("sha256", secret)
      .update(timestamp + ".")
      .update(raw)
      .digest("hex");
    await request(app.getHttpServer())
      .post("/api/v1/webhooks/acca")
      .set("x-api-key", key)
      .set("content-type", "application/json")
      .set("x-acca-event", event.evento)
      .set("x-acca-delivery", event.evento_id)
      .set("x-acca-attempt", "1")
      .set("x-acca-timestamp", timestamp)
      .set("x-acca-signature", `v1=${digest}`)
      .send(raw)
      .expect(200);
    expect(
      Buffer.from(eventCreate.mock.calls[0]![0].data.rawBody).toString(),
    ).toBe(raw);
  });

  it("rejects missing or malformed signatures and inconsistent delivery headers", async () => {
    for (const signature of ["", "sha256=" + "a".repeat(64), "v1=bad"])
      await signed(event).set("x-acca-signature", signature).expect(401);
    await signed(event).set("x-acca-event", "outro.evento").expect(400);
    await signed(event).set("x-acca-delivery", "outro-id").expect(400);
    await signed(event).set("x-acca-attempt", "0").expect(400);
    expect(eventCreate).not.toHaveBeenCalled();
  });

  it("requires the configured origin key before persisting a webhook", async () => {
    await signed(event).set("x-api-key", "incorrect").expect(401);
    expect(eventCreate).not.toHaveBeenCalled();
  });

  it("accepts forward-compatible fields according to the official schema", async () => {
    await signed({
      ...event,
      campo_futuro: "valor",
      status: "status_futuro",
    }).expect(200);
  });

  it("does not acknowledge a failed durable receipt", async () => {
    eventCreate.mockRejectedValueOnce(new Error("database unavailable"));
    await signed(event).expect(503);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("rejects invalid official payloads and large bodies", async () => {
    await signed({ ...event, resumo: null }).expect(400);
    await signed({ ...event, resumo: "x".repeat(2 * 1024 * 1024) }).expect(413);
    expect(eventCreate).not.toHaveBeenCalled();
  });

  it("accepts official conversation bodies larger than the default 64 KiB limit", async () => {
    await signed({
      ...event,
      chatlog: [
        {
          remetente: "contato",
          mensagem: "x".repeat(70000),
          date: event.data_conclusao,
        },
      ],
    }).expect(200);
    expect(eventCreate).toHaveBeenCalledTimes(1);
  });

  it("publishes the secured API contract in Swagger", async () => {
    const result = await request(app.getHttpServer())
      .get("/openapi.json")
      .set("x-api-key", key)
      .expect(200);
    expect(result.body.paths["/api/v1/chamados"].get.security).toEqual([
      { "acca-key": [] },
    ]);
    const notes = result.body.paths["/api/v1/chamados/{ticket}/notas"].post;
    expect(notes.security).toEqual([{ "acca-key": [] }]);
    expect(notes.requestBody.content["application/json"].schema).toEqual({
      $ref: "#/components/schemas/AddNoteDto",
    });
    expect(result.body.components.schemas.AddNoteDto.required).toEqual([
      "nota",
      "idempotency_key",
    ]);
    expect(notes.responses["201"].content["application/json"].schema).toEqual({
      $ref: "#/components/schemas/NoteReceiptDto",
    });
    expect(
      result.body.paths["/api/v1/chamados/{ticket}"].get.responses["200"]
        .content["application/json"].schema,
    ).toEqual({ $ref: "#/components/schemas/ChamadoDto" });
    const omada = result.body.paths["/api/v1/chamados/{ticket}/omada"].get;
    expect(omada.security).toEqual([{ "acca-key": [] }]);
    expect(omada.responses["200"].content["application/json"].schema).toEqual({
      $ref: "#/components/schemas/OmadaStatusDto",
    });
    expect(Object.keys(omada.responses)).toEqual(
      expect.arrayContaining(["200", "401", "404", "502", "503"]),
    );
    expect(
      result.body.components.schemas.OmadaStatusDto.properties.equipment_status
        .enum,
    ).toEqual(["ONLINE", "OFFLINE", "PARTIAL", "UNKNOWN"]);
    expect(result.body.paths["/api/v1/contatos/{inep}"].get.security).toEqual([
      { "acca-key": [] },
    ]);
    expect(
      result.body.paths["/api/v1/chamados"].get.parameters.map(
        (parameter: { name: string }) => parameter.name,
      ),
    ).toEqual(
      expect.arrayContaining([
        "page",
        "limit",
        "inep",
        "analista_id",
        "ticket",
        "status",
      ]),
    );
    expect(JSON.stringify(result.body)).not.toContain("private-password");
  });
});
