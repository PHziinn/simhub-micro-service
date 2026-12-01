import {
  Controller,
  Get,
  Module,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ApiSecurity, ApiTags } from "@nestjs/swagger";
import { PrismaService } from "../database/prisma.service";

@ApiTags("Health")
@ApiSecurity("acca-key")
@Controller("health")
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}
  @Get(["", "live"]) live() {
    return { status: "ok" };
  }
  @Get("ready") async ready() {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return { status: "ok" };
    } catch {
      throw new ServiceUnavailableException();
    }
  }
}

@Module({ controllers: [HealthController] })
export class HealthModule {}
