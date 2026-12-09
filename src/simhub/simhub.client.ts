import {
  BadGatewayException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { AxiosInstance, isAxiosError } from "axios";
import { SIMHUB_HTTP } from "./simhub-http";
import { SimHubAuthService } from "./simhub-auth.service";

@Injectable()
export class SimHubClient {
  private readonly logger = new Logger(SimHubClient.name);
  private retryAfter = 0;
  constructor(
    @Inject(SIMHUB_HTTP) private readonly http: AxiosInstance,
    private readonly auth: SimHubAuthService,
    private readonly config: ConfigService,
  ) {}

  assertAvailable() {
    if (Date.now() < this.retryAfter)
      throw new ServiceUnavailableException({
        retryAfter: Math.ceil((this.retryAfter - Date.now()) / 1000),
      });
  }

  async request<T>(
    method: "GET" | "POST",
    path: string,
    options: { params?: Record<string, string | number>; data?: unknown } = {},
  ): Promise<T> {
    // Internal callers only; never expose an arbitrary proxy URL to ACCA.
    if (!/^(?:chamados|agenda-contatos|chamados\/[1-9]\d*\/notas)$/.test(path))
      throw new BadGatewayException();
    this.assertAvailable();
    const url = this.config.getOrThrow<string>("SIMHUB_BASE_URL") + "/" + path;
    for (let attempt = 0; attempt < 2; attempt++) {
      const session = await this.auth.authorize(url);
      this.assertAvailable();
      try {
        const response = await this.http.request<T>({
          method,
          url,
          headers: session.headers,
          params: options.params,
          data: options.data,
        });
        await this.auth.updateCookies(response, url, session.generation);
        // Never expose the Axios response (headers/config contain session secrets).
        return response.data;
      } catch (error) {
        const status = isAxiosError(error) ? error.response?.status : undefined;
        if (status === 401) {
          this.auth.invalidate(session.generation);
          // A write must never be replayed, even after an authentication error.
          if (method === "GET" && attempt === 0) continue;
        }
        this.logger.warn({
          event: "simhub_request_failed",
          method,
          status: status ?? null,
        });
        if (status === 429 && isAxiosError(error)) {
          const header = error.response?.headers["retry-after"];
          const value = typeof header === "string" ? header : undefined;
          const seconds = value && /^\d+$/.test(value) ? Number(value) : NaN;
          const date = value ? Date.parse(value) : NaN;
          // Bound untrusted upstream headers; absent/invalid values use one minute.
          const delay = Number.isFinite(seconds)
            ? seconds * 1000
            : Number.isFinite(date)
              ? date - Date.now()
              : 60000;
          this.retryAfter = Math.max(
            this.retryAfter,
            Date.now() + Math.min(300000, Math.max(1000, delay)),
          );
          this.assertAvailable();
        }
        if (status === 401)
          throw new ServiceUnavailableException(
            "Autenticação SimHub indisponível",
          );
        throw new BadGatewayException("Falha na comunicação com SimHub");
      }
    }
    throw new ServiceUnavailableException();
  }
}
