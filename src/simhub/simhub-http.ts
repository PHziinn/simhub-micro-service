import axios from "axios";
import { ConfigService } from "@nestjs/config";

export const SIMHUB_HTTP = Symbol("SIMHUB_HTTP");
export const simHubHttpProvider = {
  provide: SIMHUB_HTTP,
  inject: [ConfigService],
  useFactory: (config: ConfigService) =>
    axios.create({
      baseURL: config.getOrThrow<string>("SIMHUB_BASE_URL") + "/",
      timeout: config.getOrThrow<number>("HTTP_TIMEOUT_MS"),
      maxRedirects: 0,
      maxContentLength: 5 * 1024 * 1024,
      maxBodyLength: 64 * 1024,
      proxy: false,
      headers: { Accept: "application/json" },
    }),
};
