import {
  CanActivate,
  ExecutionContext,
  HttpException,
  Injectable,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Request, Response } from "express";
import { PrismaService } from "../database/prisma.service";

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    // Probes do not consume the business quota. API Key is still mandatory.
    if (/^\/api\/v1\/health(?:\/(live|ready))?\/?$/.test(req.path)) return true;
    const bucket =
      req.method === "POST" && /^\/api\/v1\/webhooks\/acca\/?$/.test(req.path)
        ? "acca-webhook"
        : "acca-api";
    const limit = this.config.getOrThrow<number>("RATE_LIMIT_PER_MINUTE");
    let row: { count: number; retryAfter: number } | undefined;
    try {
      // One bounded row per quota, atomic across replicas. Clock comes from PostgreSQL.
      const rows = await this.prisma.$queryRaw<
        { count: number; retryAfter: number }[]
      >`
        INSERT INTO "RateLimitBucket" ("id", "windowStart", "count")
        VALUES (${bucket}, date_trunc('minute', statement_timestamp()), 1)
        ON CONFLICT ("id") DO UPDATE SET
          "count" = CASE WHEN "RateLimitBucket"."windowStart" = EXCLUDED."windowStart"
            THEN LEAST("RateLimitBucket"."count" + 1, ${limit + 1}) ELSE 1 END,
          "windowStart" = EXCLUDED."windowStart"
        RETURNING "count", GREATEST(1, CEIL(EXTRACT(EPOCH FROM
          ("windowStart" + interval '1 minute' - statement_timestamp()))))::int AS "retryAfter"
      `;
      row = rows[0];
      if (
        !row ||
        !Number.isInteger(row.count) ||
        !Number.isInteger(row.retryAfter)
      )
        throw new Error();
    } catch {
      res.setHeader("Retry-After", "5");
      throw new ServiceUnavailableException();
    }
    res.setHeader("X-RateLimit-Limit", limit);
    res.setHeader("X-RateLimit-Remaining", Math.max(0, limit - row.count));
    if (row.count > limit) {
      res.setHeader("Retry-After", row.retryAfter);
      throw new HttpException("Limite de requisições excedido", 429);
    }
    return true;
  }
}
