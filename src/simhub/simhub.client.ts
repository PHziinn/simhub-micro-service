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
  constructor(
    @Inject(SIMHUB_HTTP) private readonly http: AxiosInstance,
    private readonly auth: SimHubAuthService,
    private readonly config: ConfigService,
  ) {}

  async request<T>(
    method: "GET" | "POST",
    path: string,
    options: { params?: Record<string, string | number>; data?: unknown } = {},
  ): Promise<T> {
    // Internal callers only; never expose an arbitrary proxy URL to ACCA.
    if (!/^(?:chamados|agenda-contatos|chamados\/[1-9]\d*\/notas)$/.test(path))
      throw new BadGatewayException();
    const url = this.config.getOrThrow<string>("SIMHUB_BASE_URL") + "/" + path;
    for (let attempt = 0; attempt < 2; attempt++) {
      const session = await this.auth.authorize(url);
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
