import { INestApplication, ValidationPipe } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { randomUUID } from "node:crypto";
import { HttpExceptionFilter } from "../common/http-exception.filter";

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
