import {
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { AxiosInstance, AxiosResponse } from "axios";
import { CookieJar } from "tough-cookie";
import { SIMHUB_HTTP } from "./simhub-http";

interface Session {
  generation: number;
  expiresAt: number;
  bearer?: string;
  jar: CookieJar;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

@Injectable()
export class SimHubAuthService {
  private readonly logger = new Logger(SimHubAuthService.name);
  private session?: Session;
  private loginInFlight?: Promise<Session>;
  private generation = 0;
  private retryLoginAfter = 0;

  constructor(
    @Inject(SIMHUB_HTTP) private readonly http: AxiosInstance,
    private readonly config: ConfigService,
  ) {}

  private async login(): Promise<Session> {
    try {
      const response = await this.http.post<unknown>("auth/login", {
        login: this.config.getOrThrow<string>("SIMHUB_LOGIN"),
        senha: this.config.getOrThrow<string>("SIMHUB_PASSWORD"),
      });
      const outer = record(response.data);
      const body = Object.keys(record(outer.data)).length
        ? record(outer.data)
        : outer;
      const authorization = response.headers["authorization"];
      let bearer: string | undefined;
      if (
        typeof authorization === "string" &&
        /^Bearer [A-Za-z0-9\-._~+/]+=*$/i.test(authorization)
      ) {
        bearer = authorization.slice(7);
      } else if (
        typeof body.token_type === "string" &&
        body.token_type.toLowerCase() === "bearer"
      ) {
        const candidate = body.access_token ?? body.token;
        if (
          typeof candidate === "string" &&
          /^[A-Za-z0-9\-._~+/]+=*$/.test(candidate)
        )
          bearer = candidate;
      }
      const jar = new CookieJar();
      const url =
        this.config.getOrThrow<string>("SIMHUB_BASE_URL") + "/auth/login";
      await this.storeCookies(jar, response, url);
      // A cookie restricted to /auth cannot authenticate the known /chamados endpoint.
      const cookie = await jar.getCookieString(
        this.config.getOrThrow<string>("SIMHUB_BASE_URL") + "/chamados",
      );
      // A token field alone does not establish its scheme. Confirm an opaque
      // candidate with a read-only authenticated endpoint before selecting Bearer.
      if (!bearer && !cookie && body.token_type === undefined) {
        const candidate = body.access_token ?? body.accessToken ?? body.token;
        if (
          typeof candidate === "string" &&
          /^[A-Za-z0-9\-._~+/]+=*$/.test(candidate)
        ) {
          await this.http.get("chamados", {
            params: { page: 1, limit: 1 },
            headers: { Authorization: `Bearer ${candidate}` },
          });
          bearer = candidate;
        }
      }
      if (!bearer && !cookie) throw new Error("AUTH_MECHANISM_UNRECOGNIZED");
      const ttl = this.config.getOrThrow<number>("SIMHUB_SESSION_TTL_MS");
      const advertisedTtl =
        typeof body.expires_in === "number" &&
        Number.isFinite(body.expires_in) &&
        body.expires_in > 0
          ? body.expires_in * 1000
          : ttl;
      const session: Session = {
        generation: ++this.generation,
        jar,
        bearer,
        expiresAt: Date.now() + Math.min(ttl, advertisedTtl),
      };
      this.session = session;
      this.retryLoginAfter = 0;
      this.logger.log({
        event: "simhub_authenticated",
        mechanism: bearer ? "bearer" : "cookie",
      });
      return session;
    } catch {
      this.retryLoginAfter = Date.now() + 5000;
      this.logger.warn({ event: "simhub_auth_failed" });
      throw new ServiceUnavailableException("Autenticação SimHub indisponível");
    }
  }

  private async storeCookies(
    jar: CookieJar,
    response: AxiosResponse,
    url: string,
  ) {
    for (const cookie of response.headers["set-cookie"] ?? []) {
      // RFC cookie rules enforce domain, path, Secure, expiry and public suffixes.
      await jar.setCookie(cookie, url, { ignoreError: true });
    }
  }

  private async getSession(): Promise<Session> {
    if (this.session && this.session.expiresAt > Date.now())
      return this.session;
    if (this.loginInFlight) return this.loginInFlight;
    if (Date.now() < this.retryLoginAfter)
      throw new ServiceUnavailableException("Autenticação SimHub indisponível");
    this.session = undefined;
    const pending = this.login();
    this.loginInFlight = pending;
    try {
      return await pending;
    } finally {
      if (this.loginInFlight === pending) this.loginInFlight = undefined;
    }
  }

  async authorize(
    url: string,
  ): Promise<{ headers: Record<string, string>; generation: number }> {
    const base = new URL(
      this.config.getOrThrow<string>("SIMHUB_BASE_URL") + "/",
    );
    const target = new URL(url);
    if (
      target.origin !== base.origin ||
      !target.pathname.startsWith(base.pathname)
    ) {
      throw new ServiceUnavailableException("Destino SimHub inválido");
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const session = await this.getSession();
      const headers: Record<string, string> = {};
      if (session.bearer) headers.Authorization = `Bearer ${session.bearer}`;
      else {
        const cookie = await session.jar.getCookieString(url);
        if (!cookie) {
          this.invalidate(session.generation);
          continue;
        }
        headers.Cookie = cookie;
      }
      return { headers, generation: session.generation };
    }
    throw new ServiceUnavailableException("Sessão SimHub sem cookie válido");
  }

  invalidate(generation: number) {
    // A late 401 from an old request must not invalidate the replacement session.
    if (this.session?.generation === generation) this.session = undefined;
  }

  async updateCookies(
    response: AxiosResponse,
    url: string,
    generation: number,
  ) {
    if (this.session?.generation === generation)
      await this.storeCookies(this.session.jar, response, url);
  }
}
