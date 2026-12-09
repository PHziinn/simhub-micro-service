import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { AxiosError, AxiosInstance, AxiosResponse } from "axios";
import { SimHubAuthService } from "../src/simhub/simhub-auth.service";
import { SimHubClient } from "../src/simhub/simhub.client";

const base = "https://simhub.example/api/v1";
const url = base + "/chamados";
function response(data: unknown, headers = {}) {
  return { data, headers, status: 200 } as AxiosResponse;
}
function httpError(status?: number) {
  return new AxiosError(
    "sensitive remote error",
    undefined,
    undefined,
    undefined,
    status
      ? ({ status, data: { token: "do-not-leak" } } as AxiosResponse)
      : undefined,
  );
}
function setup() {
  const post = jest.fn().mockResolvedValue(
    response({
      token_type: "Bearer",
      access_token: "secret-token",
      expires_in: 3600,
    }),
  );
  const request = jest.fn().mockResolvedValue(response({ data: [] }));
  const get = jest.fn().mockRejectedValue(httpError(401));
  const http = { post, request, get } as unknown as AxiosInstance;
  const config = new ConfigService({
    SIMHUB_BASE_URL: base,
    SIMHUB_LOGIN: "private-login",
    SIMHUB_PASSWORD: "private-password",
    SIMHUB_SESSION_TTL_MS: 900000,
  });
  const auth = new SimHubAuthService(http, config);
  return {
    auth,
    client: new SimHubClient(http, auth, config),
    post,
    request,
    get,
  };
}

describe("SimHub authentication and client", () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, "log").mockImplementation();
    jest.spyOn(Logger.prototype, "warn").mockImplementation();
  });
  afterAll(() => jest.restoreAllMocks());
  afterEach(() => jest.useRealTimers());

  it("authenticates once for concurrent requests and reuses bearer", async () => {
    const { auth, post } = setup();
    const sessions = await Promise.all(
      Array.from({ length: 25 }, () => auth.authorize(url)),
    );
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("auth/login", {
      login: "private-login",
      senha: "private-password",
    });
    expect(
      sessions.every((s) => s.headers.Authorization === "Bearer secret-token"),
    ).toBe(true);
  });

  it("recognizes bearer in the real response Authorization header", async () => {
    const { auth, post } = setup();
    post.mockResolvedValue(
      response({}, { authorization: "Bearer response-token" }),
    );
    expect((await auth.authorize(url)).headers).toEqual({
      Authorization: "Bearer response-token",
    });
  });

  it("does not guess the scheme of an opaque token", async () => {
    const { auth, post } = setup();
    post.mockResolvedValue(response({ token: "opaque" }));
    await expect(auth.authorize(url)).rejects.toMatchObject({ status: 503 });
  });

  it("selects Bearer for an opaque token only after a successful read-only verification", async () => {
    const { auth, post, get } = setup();
    post.mockResolvedValue(response({ access_token: "opaque-token" }));
    get.mockResolvedValue(response({ data: [] }));
    expect((await auth.authorize(url)).headers).toEqual({
      Authorization: "Bearer opaque-token",
    });
    expect(get).toHaveBeenCalledWith("chamados", {
      params: { page: 1, limit: 1 },
      headers: { Authorization: "Bearer opaque-token" },
    });
  });

  it("reuses and rotates RFC cookies without sending their attributes", async () => {
    const { auth, post, request, client } = setup();
    post.mockResolvedValue(
      response(
        {},
        {
          "set-cookie": [
            "sid=first; Path=/api/v1; Secure; HttpOnly",
            "unrelated=hidden; Path=/elsewhere; Secure",
          ],
        },
      ),
    );
    expect((await auth.authorize(url)).headers).toEqual({
      Cookie: "sid=first",
    });
    request.mockResolvedValue(
      response(
        {},
        { "set-cookie": ["sid=rotated; Path=/api/v1; Secure; HttpOnly"] },
      ),
    );
    await client.request("GET", "chamados");
    expect((await auth.authorize(url)).headers).toEqual({
      Cookie: "sid=rotated",
    });
  });

  it("rejects cookies for a different domain or restricted path", async () => {
    const { auth, post } = setup();
    post.mockResolvedValue(
      response(
        {},
        {
          "set-cookie": [
            "sid=x; Domain=evil.example; Path=/",
            "authonly=x; Path=/api/v1/auth; Secure",
          ],
        },
      ),
    );
    await expect(auth.authorize(url)).rejects.toMatchObject({ status: 503 });
  });

  it("refreshes when the advertised TTL expires", async () => {
    jest.useFakeTimers();
    const { auth, post } = setup();
    post.mockResolvedValue(
      response({ token_type: "Bearer", access_token: "short", expires_in: 1 }),
    );
    await auth.authorize(url);
    jest.advanceTimersByTime(1001);
    await auth.authorize(url);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("performs one shared replacement login for concurrent 401s", async () => {
    const { client, post, request } = setup();
    let oldRequests = 0;
    request.mockImplementation(
      async (config: { headers: Record<string, string> }) => {
        if (config.headers.Authorization === "Bearer secret-token") {
          oldRequests++;
          throw httpError(401);
        }
        return response({ ok: true });
      },
    );
    post
      .mockResolvedValueOnce(
        response({ token_type: "Bearer", access_token: "secret-token" }),
      )
      .mockResolvedValue(
        response({ token_type: "Bearer", access_token: "new-token" }),
      );
    await Promise.all(
      Array.from({ length: 10 }, () => client.request("GET", "chamados")),
    );
    expect(oldRequests).toBe(10);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("stops after the second 401 and does not leak upstream secrets", async () => {
    const { client, post, request } = setup();
    request.mockRejectedValue(httpError(401));
    await expect(client.request("GET", "chamados")).rejects.toMatchObject({
      status: 503,
    });
    expect(post).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each([undefined, 401, 403, 500, 502, 503])(
    "does not replay a note after error %s",
    async (status) => {
      const { client, request } = setup();
      request.mockRejectedValue(httpError(status));
      await expect(
        client.request("POST", "chamados/1183/notas", {
          data: { nota: "text" },
        }),
      ).rejects.toMatchObject({ status: status === 401 ? 503 : 502 });
      expect(request).toHaveBeenCalledTimes(1);
    },
  );

  it("blocks arbitrary destinations before login", async () => {
    const { auth, client, post } = setup();
    await expect(
      auth.authorize("https://evil.example/api/v1/chamados"),
    ).rejects.toThrow();
    await expect(
      client.request("GET", "https://evil.example/"),
    ).rejects.toThrow();
    expect(post).not.toHaveBeenCalled();
  });

  it.each([
    "30",
    new Date(Date.now() + 30000).toUTCString(),
    undefined,
    "invalid",
  ])(
    "pauses all upstream requests after 429 with Retry-After %s",
    async (header) => {
      jest.useFakeTimers();
      const { client, request, post } = setup();
      const error = httpError(429);
      error.response!.headers = { "retry-after": header };
      request.mockRejectedValueOnce(error);
      await expect(client.request("GET", "chamados")).rejects.toMatchObject({
        status: 503,
      });
      await expect(
        client.request("GET", "agenda-contatos"),
      ).rejects.toMatchObject({ status: 503 });
      await expect(
        client.request("POST", "chamados/1183/notas"),
      ).rejects.toMatchObject({ status: 503 });
      expect(() => client.assertAvailable()).toThrow();
      expect(request).toHaveBeenCalledTimes(1);
      expect(post).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(60000);
      expect(() => client.assertAvailable()).not.toThrow();
      await expect(client.request("GET", "chamados")).resolves.toEqual({
        data: [],
      });
      expect(request).toHaveBeenCalledTimes(2);
    },
  );

  it("honors the upstream cooldown deadline without extending it on rejected calls", async () => {
    jest.useFakeTimers();
    const { client, request } = setup();
    const error = httpError(429);
    error.response!.headers = { "retry-after": "30" };
    request.mockRejectedValueOnce(error);
    await expect(client.request("GET", "chamados")).rejects.toMatchObject({
      response: { retryAfter: 30 },
    });
    jest.advanceTimersByTime(29000);
    await expect(client.request("GET", "chamados")).rejects.toMatchObject({
      response: { retryAfter: 1 },
    });
    expect(request).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1000);
    await expect(client.request("GET", "chamados")).resolves.toEqual({
      data: [],
    });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("shares login failure and applies a cooldown", async () => {
    const { auth, post } = setup();
    post.mockRejectedValue(new Error("private-password"));
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => auth.authorize(url)),
    );
    expect(results.every((result) => result.status === "rejected")).toBe(true);
    await expect(auth.authorize(url)).rejects.toThrow();
    expect(post).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(results)).not.toContain("private-password");
  });
});
