import "reflect-metadata";
import { writeFileSync } from "node:fs";
import { Test } from "@nestjs/testing";
import { PrismaService } from "../src/database/prisma.service";
import { configureApp } from "../src/config/configure-app";
import { createApiDocument } from "../src/config/openapi";
import { accaEvent } from "../test/acca.fixture";

async function main() {
  // Offline generation: override private credentials and never connect to services.
  Object.assign(process.env, {
    SIMHUB_LOGIN: "offline",
    SIMHUB_PASSWORD: "offline",
    ACCA_API_KEY: "offline-key-".repeat(4),
    ACCA_WEBHOOK_SECRET: "offline-hmac-".repeat(4),
    DATABASE_URL: "postgresql://offline:offline@localhost/offline",
    SWAGGER_ENABLED: "false",
  });
  const { AppModule } = await import("../src/app.module");
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PrismaService)
    .useValue({})
    .compile();
  const app = module.createNestApplication({ logger: false, rawBody: true });
  try {
    configureApp(app);
    const document = createApiDocument(app);
    writeFileSync("openapi.json", JSON.stringify(document, null, 2) + "\n");
    const items = Object.entries(document.paths).flatMap(([path, definition]) =>
      (["get", "post"] as const).flatMap((method) => {
        const operation = definition?.[method];
        if (!operation) return [];
        const url =
          "{{baseUrl}}" +
          path
            .replace("/api/v1", "")
            .replace("{ticket}", "{{ticket}}")
            .replace("{inep}", "{{inep}}");
        const webhook = path.endsWith("/webhooks/acca");
        const body = webhook
          ? accaEvent
          : path.endsWith("/notas")
            ? {
                nota: "Contato realizado com o responsável.",
                idempotency_key: "{{idempotencyKey}}",
              }
            : undefined;
        return [
          {
            name: operation.summary ?? `${method.toUpperCase()} ${path}`,
            request: {
              method: method.toUpperCase(),
              header: [
                ...(body
                  ? [{ key: "Content-Type", value: "application/json" }]
                  : []),
                ...(webhook
                  ? [
                      { key: "X-Acca-Event", value: "chamado.finalizado" },
                      { key: "X-Acca-Delivery", value: accaEvent.evento_id },
                      { key: "X-Acca-Attempt", value: "1" },
                      { key: "X-Acca-Timestamp", value: "{{timestamp}}" },
                      { key: "X-Acca-Signature", value: "{{signature}}" },
                    ]
                  : []),
              ],
              url:
                url +
                (operation.parameters?.some(
                  (p) => "name" in p && p.name === "page",
                )
                  ? "?page=1&limit=20"
                  : ""),
              ...(body
                ? {
                    body: {
                      mode: "raw",
                      raw: JSON.stringify(body, null, 2),
                      options: { raw: { language: "json" } },
                    },
                  }
                : {}),
              description:
                "baseUrl inclui /api/v1. Dados ilustrativos. Configure segredos somente no ambiente privado do Postman.",
            },
            ...(webhook
              ? {
                  event: [
                    {
                      listen: "prerequest",
                      script: {
                        type: "text/javascript",
                        exec: [
                          'const secret = pm.environment.get("webhookSecret");',
                          'if (!secret) throw new Error("Configure webhookSecret no ambiente privado");',
                          "const timestamp = String(Math.floor(Date.now() / 1000));",
                          "const raw = pm.variables.replaceIn(pm.request.body.raw);",
                          'const CryptoJS = require("crypto-js");',
                          'pm.variables.set("timestamp", timestamp);',
                          'pm.variables.set("signature", "v1=" + CryptoJS.HmacSHA256(timestamp + "." + raw, secret).toString(CryptoJS.enc.Hex));',
                        ],
                      },
                    },
                  ],
                }
              : {}),
          },
        ];
      }),
    );
    writeFileSync(
      "postman_collection.json",
      JSON.stringify(
        {
          info: {
            name: "SimHub — ACCA",
            schema:
              "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
            description:
              "URLs de homologação e produção a definir. Não exporte valores privados do ambiente.",
          },
          auth: {
            type: "apikey",
            apikey: [
              { key: "key", value: "X-API-Key", type: "string" },
              { key: "value", value: "{{apiKey}}", type: "string" },
              { key: "in", value: "header", type: "string" },
            ],
          },
          variable: [
            { key: "baseUrl", value: "http://localhost:3000/api/v1" },
            { key: "apiKey", value: "" },
            { key: "ticket", value: accaEvent.ticket },
            { key: "inep", value: "00123456" },
            { key: "idempotencyKey", value: "acca-exemplo-001" },
          ],
          item: items,
        },
        null,
        2,
      ) + "\n",
    );
  } finally {
    await app.close();
  }
}
void main().catch(() => {
  process.stderr.write("Falha ao exportar contratos\n");
  process.exitCode = 1;
});
