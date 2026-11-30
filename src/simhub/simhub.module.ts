import { Module } from "@nestjs/common";
import { SimHubAuthService } from "./simhub-auth.service";
import { SimHubClient } from "./simhub.client";
import { simHubHttpProvider } from "./simhub-http";

@Module({
  providers: [simHubHttpProvider, SimHubAuthService, SimHubClient],
  exports: [SimHubClient],
})
export class SimHubModule {}
