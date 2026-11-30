import { BadGatewayException } from "@nestjs/common";

export function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new BadGatewayException("Resposta SimHub inválida");
  return value as Record<string, unknown>;
}

// Only explicitly approved scalar fields can cross the integration boundary.
export function project(
  value: unknown,
  keys: readonly string[],
): Record<string, string | number | boolean | null> {
  const source = asRecord(value);
  const output: Record<string, string | number | boolean | null> = {};
  for (const key of keys) {
    const field = source[key];
    if (
      field === null ||
      typeof field === "string" ||
      typeof field === "boolean" ||
      (typeof field === "number" && Number.isFinite(field))
    )
      output[key] = field;
  }
  return output;
}

export function paginated<T>(value: unknown, map: (item: unknown) => T) {
  const body = asRecord(value);
  if (
    !Array.isArray(body.data) ||
    body.data.length > 100 ||
    !["total", "page", "limit", "totalPages"].every(
      (key) => Number.isSafeInteger(body[key]) && (body[key] as number) >= 0,
    )
  ) {
    throw new BadGatewayException("Resposta SimHub inválida");
  }
  return {
    data: body.data.map(map),
    total: body.total as number,
    page: body.page as number,
    limit: body.limit as number,
    totalPages: body.totalPages as number,
  };
}
