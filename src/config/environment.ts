export function validateEnvironment(env: Record<string, unknown>) {
  const result = { ...env };
  const appEnv = env.APP_ENV ?? "homolog";
  if (
    !["development", "test", "homolog", "production"].includes(String(appEnv))
  )
    throw new Error("Configuração inválida: APP_ENV");
  result.APP_ENV = appEnv;
  const publicBase = String(env.PUBLIC_BASE_URL ?? "");
  if (publicBase) {
    try {
      const url = new URL(publicBase);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        url.pathname !== "/"
      )
        throw new Error();
      result.PUBLIC_BASE_URL = url.origin;
    } catch {
      throw new Error(
        "Configuração inválida: PUBLIC_BASE_URL exige origem HTTPS sem caminho, credenciais, query ou fragmento",
      );
    }
  } else result.PUBLIC_BASE_URL = "";
  for (const key of [
    "SIMHUB_LOGIN",
    "SIMHUB_PASSWORD",
    "ACCA_API_KEY",
    "ACCA_WEBHOOK_SECRET",
    "DATABASE_URL",
  ]) {
    if (typeof env[key] !== "string" || !(env[key] as string).trim()) {
      throw new Error(`Configuração obrigatória ausente: ${key}`);
    }
  }
  for (const key of ["ACCA_API_KEY", "ACCA_WEBHOOK_SECRET"]) {
    if ((env[key] as string).length < 32)
      throw new Error(
        `Configuração inválida: ${key} exige ao menos 32 caracteres`,
      );
  }
  const base = String(
    env.SIMHUB_BASE_URL ?? "https://simhub-iu.gtsnet.com.br/api/v1",
  );
  try {
    const url = new URL(base);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new Error();
    result.SIMHUB_BASE_URL = url.toString().replace(/\/$/, "");
  } catch {
    throw new Error(
      "Configuração inválida: SIMHUB_BASE_URL exige HTTPS sem credenciais, query ou fragmento",
    );
  }
  try {
    if (
      !["postgres:", "postgresql:"].includes(
        new URL(String(env.DATABASE_URL)).protocol,
      )
    )
      throw new Error();
  } catch {
    throw new Error("Configuração inválida: DATABASE_URL");
  }
  for (const [key, fallback, max] of [
    ["PORT", 3000, 65535],
    ["RATE_LIMIT_PER_MINUTE", 120, 10000],
    ["HTTP_TIMEOUT_MS", 10000, 60000],
    ["SIMHUB_SESSION_TTL_MS", 900000, 86400000],
    ["SIMHUB_QUERY_CACHE_TTL_MS", 30000, 300000],
    ["SIMHUB_SNAPSHOT_REFRESH_MS", 60000, 3600000],
    ["SIMHUB_SNAPSHOT_MAX_AGE_MS", 300000, 86400000],
    ["OMADA_STATUS_MAX_AGE_MS", 300000, 86400000],
    ["SIMHUB_CACHE_MAX_ENTRIES", 200, 2000],
    ["SIMHUB_MAX_QUERY_PAGES", 1000, 10000],
  ] as const) {
    const value = Number(env[key] ?? fallback);
    if (!Number.isInteger(value) || value < 1 || value > max)
      throw new Error(`Configuração inválida: ${key}`);
    result[key] = value;
  }
  if (
    Number(result.SIMHUB_SNAPSHOT_MAX_AGE_MS) <=
    Number(result.SIMHUB_SNAPSHOT_REFRESH_MS)
  )
    throw new Error(
      "Configuração inválida: SIMHUB_SNAPSHOT_MAX_AGE_MS deve superar SIMHUB_SNAPSHOT_REFRESH_MS",
    );
  if (
    env.SWAGGER_ENABLED !== undefined &&
    !["true", "false"].includes(String(env.SWAGGER_ENABLED))
  ) {
    throw new Error("Configuração inválida: SWAGGER_ENABLED");
  }
  result.SWAGGER_ENABLED = env.SWAGGER_ENABLED === "true";
  for (const [key, pattern] of [
    ["ACCA_N1_ALLOWED_TICKETS", /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/],
  ] as const) {
    const value = env[key] ?? "";
    if (
      typeof value !== "string" ||
      (value.trim() &&
        value.split(",").some((item) => !pattern.test(item.trim())))
    )
      throw new Error(`Configuração inválida: ${key}`);
    result[key] = value;
  }
  try {
    const mapping = JSON.parse(
      String(env.SIMHUB_CHAMADOS_FILTER_MAP ?? "{}"),
    ) as unknown;
    if (!mapping || typeof mapping !== "object" || Array.isArray(mapping))
      throw new Error();
    const entries = Object.entries(mapping);
    if (
      entries.some(
        ([key, value]) =>
          !["inep", "analista_id", "ticket", "status"].includes(key) ||
          typeof value !== "string" ||
          !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value) ||
          ["page", "limit", "__proto__", "constructor", "prototype"].includes(
            value,
          ),
      ) ||
      new Set(entries.map(([, value]) => value)).size !== entries.length
    )
      throw new Error();
    result.SIMHUB_CHAMADOS_FILTER_MAP = JSON.stringify(mapping);
  } catch {
    throw new Error("Configuração inválida: SIMHUB_CHAMADOS_FILTER_MAP");
  }
  return result;
}
