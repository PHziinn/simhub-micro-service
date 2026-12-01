import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import { AppModule } from "./app.module";
import { configureApp } from "./config/configure-app";
import { SafeLogger } from "./common/safe-logger";

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    rawBody: true,
    abortOnError: false,
    logger: new SafeLogger({ json: true }),
  });
  configureApp(app);
  await app.listen(
    app.get(ConfigService).getOrThrow<number>("PORT"),
    "0.0.0.0",
  );
}
void bootstrap().catch(() => {
  // Startup errors may contain database URLs or library objects. Do not serialize them.
  process.stderr.write(
    "Falha ao iniciar; verifique configuração e dependências.\n",
  );
  process.exitCode = 1;
});
