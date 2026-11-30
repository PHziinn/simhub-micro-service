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
    });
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
});
