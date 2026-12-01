import { ExecutionContext, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { RateLimitGuard } from "../src/auth/rate-limit.guard";
import { PrismaService } from "../src/database/prisma.service";

describe("Shared rate limit", () => {
  const query = jest.fn();
  const headers = new Map<string, unknown>();
  const context = (path = "/api/v1/chamados", method = "GET") =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({ path, method }),
        getResponse: () => ({
          setHeader: (key: string, value: unknown) => headers.set(key, value),
        }),
      }),
    }) as ExecutionContext;
  const guard = new RateLimitGuard(
    { $queryRaw: query } as unknown as PrismaService,
    new ConfigService({ RATE_LIMIT_PER_MINUTE: 120 }),
  );
  beforeEach(() => {
    query.mockReset();
    headers.clear();
  });
  it("allows the last request and rejects the next one with Retry-After", async () => {
    query
      .mockResolvedValueOnce([{ count: 120, retryAfter: 12 }])
      .mockResolvedValueOnce([{ count: 121, retryAfter: 11 }]);
    await expect(guard.canActivate(context())).resolves.toBe(true);
    expect(headers.get("X-RateLimit-Remaining")).toBe(0);
    await expect(guard.canActivate(context())).rejects.toMatchObject({
      status: 429,
    });
    expect(headers.get("Retry-After")).toBe(11);
  });
  it("fails closed on database errors and malformed results", async () => {
    query
      .mockRejectedValueOnce(new Error("private-database-url"))
      .mockResolvedValueOnce([]);
    await expect(guard.canActivate(context())).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    await expect(guard.canActivate(context())).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(headers.get("Retry-After")).toBe("5");
  });
  it.each([
    "/api/v1/health",
    "/api/v1/health/",
    "/api/v1/health/live",
    "/api/v1/health/ready",
  ])("does not consume quotas for probe %s", async (path) => {
    await expect(guard.canActivate(context(path))).resolves.toBe(true);
    expect(query).not.toHaveBeenCalled();
  });
  it("uses a separate quota for webhook deliveries", async () => {
    query.mockResolvedValue([{ count: 1, retryAfter: 60 }]);
    await guard.canActivate(context("/api/v1/webhooks/acca", "POST"));
    expect(query.mock.calls[0]).toContain("acca-webhook");
  });
});
