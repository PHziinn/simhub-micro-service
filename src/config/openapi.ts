import { INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";

export function createApiDocument(app: INestApplication) {
  const options = new DocumentBuilder()
    .setTitle("SimHub — Integração ACCA")
    .setVersion("1.0.0")
    .setDescription(
      "Camada autenticada de integração. URLs públicas de homologação e produção pendentes de definição. Rate limit: 120 requisições/minuto por quota (API e webhook separados), configurável. Sem encerramento automático de chamados.",
    )
    .addServer(
      "/",
      "Mesmo host; domínios de homologação e produção ainda não definidos",
    )
    .addApiKey({ type: "apiKey", in: "header", name: "X-API-Key" }, "acca-key")
    .build();
  const document = SwaggerModule.createDocument(app, options);
  // The official callback is JSON Schema 2020-12. Expose equivalent OAS 3.0
  // syntax, while runtime validation keeps using the original schema.
  const normalize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(normalize);
    if (!value || typeof value !== "object") return value;
    const node = Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !["$schema", "$id"].includes(key))
        .map(([key, child]) => [key, normalize(child)]),
    );
    if ("const" in node) {
      node.enum = [node.const];
      node.type ??= typeof node.const;
      delete node.const;
    }
    if (Array.isArray(node.type) && node.type.includes("null")) {
      node.type = node.type.find((type) => type !== "null");
      node.nullable = true;
    }
    if (Array.isArray(node.enum) && !node.type) {
      node.type = "string";
      if (node.enum.includes(null)) node.nullable = true;
    }
    return node;
  };
  const webhook = document.paths["/api/v1/webhooks/acca"]?.post;
  if (webhook?.requestBody && !("$ref" in webhook.requestBody)) {
    const media = webhook.requestBody.content["application/json"];
    if (media?.schema) {
      media.schema = normalize(media.schema) as typeof media.schema;
      if (
        media.schema &&
        "properties" in media.schema &&
        media.schema.properties
      ) {
        media.schema.properties.status = {
          type: "string",
          description:
            "Status oficial; valores novos são aceitos como inconclusivo",
        };
      }
    }
  }
  document.components ??= {};
  document.components.schemas ??= {};
  document.components.schemas.IntegrationError = {
    type: "object",
    required: ["statusCode", "message", "requestId"],
    properties: {
      statusCode: { type: "integer", example: 401 },
      message: { type: "string", example: "Requisição rejeitada" },
      requestId: { type: "string", format: "uuid" },
    },
  };
  for (const path of Object.values(document.paths)) {
    for (const method of ["get", "post"] as const) {
      const operation = path?.[method];
      if (!operation) continue;
      for (const [code, description] of Object.entries({
        "400": "Parâmetros, JSON ou cabeçalhos inválidos",
        "401": "API Key ou assinatura ausente/inválida",
        "413": "Corpo acima do limite: 64 KiB geral, 2 MiB webhook",
        "429": "Quota por minuto excedida; respeite Retry-After",
        "500": "Falha interna sanitizada; use requestId para suporte",
        "503": "Dependência indisponível; respeite Retry-After",
      })) {
        operation.responses[code] ??= { description };
      }
      for (const [code, response] of Object.entries(operation.responses)) {
        if (!response || "$ref" in response || Number(code) < 400) continue;
        response.content = {
          "application/json": {
            schema: { $ref: "#/components/schemas/IntegrationError" },
          },
        };
        if (["429", "503"].includes(code))
          response.headers = {
            "Retry-After": {
              description: "Espera mínima em segundos",
              schema: { type: "integer", minimum: 1 },
            },
          };
      }
      const response = operation.responses["200"];
      if (method === "get" && response && !("$ref" in response)) {
        if (!response.content && operation.tags?.includes("Health")) {
          response.content = {
            "application/json": {
              schema: {
                type: "object",
                required: ["status"],
                properties: { status: { type: "string", enum: ["ok"] } },
              },
            },
          };
        }
      }
    }
  }
  return document;
}
