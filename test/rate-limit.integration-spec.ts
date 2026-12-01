import "reflect-metadata";
import { ConfigService } from "@nestjs/config";
import { ExecutionContext } from "@nestjs/common";
import { PrismaService } from "../src/database/prisma.service";
import { RateLimitGuard } from "../src/auth/rate-limit.guard";

describe("PostgreSQL atomic rate limit across replicas", () => {
  let prisma: PrismaService;
  const context = (path: string) =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({ path, method: "GET" }),
        getResponse: () => ({ setHeader: () => undefined }),
      }),
    }) as ExecutionContext;
  beforeAll(async () => {
    const url = process.env.TEST_DATABASE_URL;
    if (!url || !new URL(url).pathname.endsWith("_test"))
      throw new Error("Banco exclusivo terminado em _test obrigatório");
    prisma = new PrismaService(new ConfigService({ DATABASE_URL: url }));
    await prisma.$connect();
    await prisma.rateLimitBucket.deleteMany();
  });
  afterAll(async () => {
    if (prisma) {
      await prisma.rateLimitBucket.deleteMany();
      await prisma.$disconnect();
    }
  });
  it("admits exactly the quota under concurrent replicas and resets an expired window", async () => {
    const guards = Array.from(
      { length: 4 },
      () =>
        new RateLimitGuard(
          prisma,
          new ConfigService({ RATE_LIMIT_PER_MINUTE: 10 }),
        ),
    );
    const results = await Promise.allSettled(
      Array.from({ length: 30 }, (_, i) =>
        guards[i % 4]!.canActivate(context("/api/v1/chamados")),
      ),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(10);
    for (const result of results)
      if (result.status === "rejected")
        expect(result.reason).toMatchObject({ status: 429 });
    await prisma.rateLimitBucket.updateMany({
      data: { windowStart: new Date(0) },
    });
    await expect(
      guards[0]!.canActivate(context("/api/v1/chamados")),
    ).resolves.toBe(true);
  });
});
