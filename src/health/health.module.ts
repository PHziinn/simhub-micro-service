import {
  Controller,
  Get,
  Module,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ApiSecurity, ApiTags } from "@nestjs/swagger";
import { PrismaService } from "../database/prisma.service";
import { SimHubClient } from "../simhub/simhub.client";
import { SimHubModule } from "../simhub/simhub.module";
import { QueryCache, SimHubQueryModule } from "../simhub/simhub-query.module";

@ApiTags("Health")
@ApiSecurity("acca-key")
@Controller("health")
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly simhub: SimHubClient,
    private readonly cache: QueryCache,
  ) {}
  @Get(["", "live"]) live() {
    return { status: "ok" };
  }
  @Get("ready") async ready() {
    // Passive check: probes must not spend the upstream request quota.
    if (!this.cache.hasUsableSnapshots()) this.simhub.assertAvailable();
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return { status: "ok" };
    } catch {
      throw new ServiceUnavailableException();
    }
  }
}

@Module({
  imports: [SimHubModule, SimHubQueryModule],
  controllers: [HealthController],
})
export class HealthModule {}
