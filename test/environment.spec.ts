import { validateEnvironment } from "../src/config/environment";

const valid = {
  SIMHUB_LOGIN: "private-login",
  SIMHUB_PASSWORD: "private-password",
  ACCA_API_KEY: "a".repeat(32),
  ACCA_WEBHOOK_SECRET: "s".repeat(32),
  DATABASE_URL: "postgresql://user:pass@localhost/db",
};

describe("environment", () => {
  it("defaults to the supplied HTTPS endpoint", () => {
    expect(validateEnvironment(valid)).toMatchObject({
      PORT: 3000,
      SIMHUB_BASE_URL: "https://simhub-iu.gtsnet.com.br/api/v1",
      SWAGGER_ENABLED: false,
      OMADA_STATUS_MAX_AGE_MS: 300000,
      SIMHUB_SNAPSHOT_REFRESH_MS: 60000,
      SIMHUB_SNAPSHOT_MAX_AGE_MS: 300000,
      APP_ENV: "homolog",
      PUBLIC_BASE_URL: "",
    });
  });
  it("accepts a configurable public HTTPS origin", () => {
    expect(
      validateEnvironment({
        ...valid,
        APP_ENV: "production",
        PUBLIC_BASE_URL: "https://api.example.org/",
      }),
    ).toMatchObject({
      APP_ENV: "production",
      PUBLIC_BASE_URL: "https://api.example.org",
    });
  });
  it.each([
    "http://api.example.org",
    "https://user:secret@api.example.org",
    "https://api.example.org/api/v1",
    "https://api.example.org?token=secret",
    "https://api.example.org/#fragment",
    "invalid",
  ])(
    "rejects unsafe public origin %s without exposing its value",
    (PUBLIC_BASE_URL) => {
      expect(() => validateEnvironment({ ...valid, PUBLIC_BASE_URL })).toThrow(
        /^Configuração inválida: PUBLIC_BASE_URL exige origem HTTPS sem caminho, credenciais, query ou fragmento$/,
      );
    },
  );
  it("rejects unknown application environments", () => {
    expect(() => validateEnvironment({ ...valid, APP_ENV: "unknown" })).toThrow(
      "APP_ENV",
    );
  });
  it.each([
    "http://simhub.example",
    "https://user:password@simhub.example",
    "https://simhub.example?token=secret",
  ])("rejects unsafe base %s", (base) => {
    expect(() =>
      validateEnvironment({ ...valid, SIMHUB_BASE_URL: base }),
    ).toThrow("SIMHUB_BASE_URL");
  });
  it("fails closed on missing credentials without printing values", () => {
    expect(() =>
      validateEnvironment({ ...valid, SIMHUB_PASSWORD: "" }),
    ).toThrow("SIMHUB_PASSWORD");
    expect(() =>
      validateEnvironment({ ...valid, ACCA_API_KEY: "short" }),
    ).toThrow("ACCA_API_KEY");
  });
  it.each(["0", "65536", "NaN", "3000.5"])(
    "rejects invalid port %s",
    (PORT) => {
      expect(() => validateEnvironment({ ...valid, PORT })).toThrow("PORT");
    },
  );
  it.each([
    { ACCA_N1_ALLOWED_TICKETS: "*" },
    { SIMHUB_QUERY_CACHE_TTL_MS: "0" },
    { SIMHUB_SNAPSHOT_REFRESH_MS: "0" },
    { SIMHUB_SNAPSHOT_MAX_AGE_MS: "0" },
    {
      SIMHUB_SNAPSHOT_REFRESH_MS: "300000",
      SIMHUB_SNAPSHOT_MAX_AGE_MS: "300000",
    },
    { OMADA_STATUS_MAX_AGE_MS: "0" },
    { OMADA_STATUS_MAX_AGE_MS: "86400001" },
    { OMADA_STATUS_MAX_AGE_MS: "NaN" },
    { SIMHUB_CACHE_MAX_ENTRIES: "-1" },
    { SIMHUB_MAX_QUERY_PAGES: "1.5" },
    { SIMHUB_CHAMADOS_FILTER_MAP: '{"ticket":"page"}' },
    { SIMHUB_CHAMADOS_FILTER_MAP: '{"ticket":"constructor"}' },
    { SIMHUB_CHAMADOS_FILTER_MAP: '{"unknown":"ticket"}' },
    { SIMHUB_CHAMADOS_FILTER_MAP: '{"ticket":"ticket","status":"ticket"}' },
    { SIMHUB_CHAMADOS_FILTER_MAP: "[]" },
    { SIMHUB_CHAMADOS_FILTER_MAP: "null" },
  ])("rejects unsafe scope/cache/filter configuration %j", (config) => {
    expect(() => validateEnvironment({ ...valid, ...config })).toThrow(
      "Configuração inválida",
    );
  });
});
