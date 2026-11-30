import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { validateEnvironment } from "./config/environment";
import { DatabaseModule } from "./database/database.module";
import { AuthModule } from "./auth/auth.module";
import { SimHubModule } from "./simhub/simhub.module";
import { ChamadosModule } from "./chamados/chamados.module";
import { ContatosModule } from "./contatos/contatos.module";
import { OmadaModule } from "./omada/omada.module";
import { NotasModule } from "./notas/notas.module";
import { WebhooksModule } from "./webhooks/webhooks.module";
import { HealthModule } from "./health/health.module";

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnvironment }),
    DatabaseModule,
    AuthModule,
    SimHubModule,
    ChamadosModule,
    ContatosModule,
    OmadaModule,
    NotasModule,
    WebhooksModule,
    HealthModule,
  ],
})
export class AppModule {}
