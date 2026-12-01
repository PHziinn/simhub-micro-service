import { INestApplication, ValidationPipe } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { randomUUID } from "node:crypto";
import { HttpExceptionFilter } from "../common/http-exception.filter";
import { secretEquals } from "../auth/api-key.guard";
import { NextFunction, Request, Response } from "express";

export function configureApp(app: INestApplication) {
  app.setGlobalPrefix("api/v1");
  app.enableShutdownHooks();
  app.use(
    (
      _req: unknown,
      res: { setHeader: (name: string, value: string) => void },
      next: () => void,
    ) => {
      res.setHeader("x-request-id", randomUUID());
      res.setHeader("cache-control", "no-store");
      res.setHeader("x-content-type-options", "nosniff");
      next();
    },
  );
  // Register through Nest to preserve the rawBody verification hook.
  // ACCA includes the complete conversation and media metadata in its callback.
  // Match this route before the smaller parser used by the other APIs.
  (
    app as import("@nestjs/platform-express").NestExpressApplication
  ).useBodyParser("json", {
    limit: "2mb",
    type: (req) =>
      /^\/api\/v1\/webhooks\/acca\/?(?:\?|$)/.test(req.url ?? "") &&
      /^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? ""),
  });
  (
    app as import("@nestjs/platform-express").NestExpressApplication
  ).useBodyParser("json", { limit: "64kb" });
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
      validationError: { target: false, value: false },
    }),
  );
  app.useGlobalFilters(new HttpExceptionFilter());
  if (app.get(ConfigService).get<boolean>("SWAGGER_ENABLED")) {
    // Swagger uses Express middleware, so Nest's global guard does not run here.
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (!/^\/api\/docs(?:[/?-]|$)/.test(req.path)) return next();
      const key = req.headers["x-api-key"];
      if (
        typeof key !== "string" ||
        !secretEquals(
          key,
          app.get(ConfigService).getOrThrow<string>("ACCA_API_KEY"),
        )
      ) {
        res.status(401).json({
          statusCode: 401,
          message: "Requisição rejeitada",
          requestId: res.getHeader("x-request-id"),
        });
        return;
      }
      next();
    });
    const options = new DocumentBuilder()
      .setTitle("simhub-micro-service")
      .setVersion("1.0.0")
      .setDescription(
        "Integração SimHub/ACCA — EACE Aprender Conectado. Consulta de chamados e contatos, inclusão de notas e recebimento persistido de eventos ACCA.",
      )
      .addApiKey(
        { type: "apiKey", in: "header", name: "x-api-key" },
        "acca-key",
      )
      .build();
    SwaggerModule.setup(
      "api/docs",
      app,
      SwaggerModule.createDocument(app, options),
      { swaggerOptions: { persistAuthorization: false } },
    );
  }
}
