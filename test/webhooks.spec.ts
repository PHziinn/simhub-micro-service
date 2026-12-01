import "reflect-metadata";
import { ExecutionContext } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createHmac } from "node:crypto";
import { WebhookSignatureGuard } from "../src/webhooks/webhook-signature.guard";
import {
  technicalNote,
  validateAccaEvent,
} from "../src/webhooks/acca-contract";
import { accaEvent } from "./acca.fixture";

describe("ACCA official signature contract", () => {
  const secret = "s".repeat(32);
  const rawBody = Buffer.from('{ "resumo": "A conexão não voltou ☂" }\n');
  const guard = new WebhookSignatureGuard(
    new ConfigService({ ACCA_WEBHOOK_SECRET: secret }),
  );
  function verify(
    options: {
      timestamp?: string;
      signature?: string;
      body?: Buffer;
      missingBody?: boolean;
    } = {},
  ) {
    const timestamp =
      options.timestamp ?? String(Math.floor(Date.now() / 1000));
    const digest = createHmac("sha256", secret)
      .update(timestamp + ".")
      .update(rawBody)
      .digest("hex");
    const req = {
      rawBody: options.missingBody ? undefined : (options.body ?? rawBody),
      headers: {
        "x-acca-timestamp": timestamp,
        "x-acca-signature":
          options.signature?.replace("DIGEST", digest) ?? `v1=${digest}`,
      },
    };
    return guard.canActivate({
      switchToHttp: () => ({ getRequest: () => req }),
    } as ExecutionContext);
  }

  it("authenticates original UTF-8 bytes and supports rotation signatures", () => {
    expect(verify()).toBe(true);
    expect(verify({ signature: `v1=${"0".repeat(64)}, v1=DIGEST` })).toBe(true);
  });
  it.each([
    "",
    "sha256=DIGEST",
    "v1=abc",
    `v1=${"0".repeat(64)}`,
    `v1=${"é".repeat(64)}`,
  ])("rejects invalid signature %s", (signature) =>
    expect(() => verify({ signature })).toThrow(),
  );
  it("rejects body changes, missing raw bytes, stale and future timestamps", () => {
    expect(() =>
      verify({ body: Buffer.from(rawBody.toString().trim()) }),
    ).toThrow();
    expect(() => verify({ missingBody: true })).toThrow();
    for (const delta of [-301, 301])
      expect(() =>
        verify({ timestamp: String(Math.floor(Date.now() / 1000) + delta) }),
      ).toThrow();
    expect(() => verify({ timestamp: "NaN" })).toThrow();
  });
});

describe("ACCA payload validation and evidence-only note", () => {
  it.each([
    { evento: "outro.evento" },
    { resumo: "" },
    { conclusao: null },
    { duracao_total_segundos: -1 },
    { duracao_util_segundos: 1.1 },
    { data_conclusao: "ontem" },
    { desfecho_n1: "D5" },
    { chatlog: [{ mensagem: "incompleto" }] },
    { contatos_indicados: [{ nome: "Contato" }] },
    { midias: [{ id: "incompleto" }] },
  ])("rejects malformed official fields %#", (override) => {
    expect(() => validateAccaEvent({ ...accaEvent, ...override })).toThrow();
  });
  it("requires nullable fields instead of silently dropping missing values", () => {
    const { motivo: _motivo, ...event } = accaEvent;
    expect(() => validateAccaEvent(event)).toThrow();
  });
  it("accepts new fields and handles unknown statuses as inconclusivo", () => {
    const event = validateAccaEvent({
      ...accaEvent,
      status: "futuro",
      extra: "ignore",
    });
    const note = technicalNote(event);
    expect(note).toContain("inconclusivo (status desconhecido)");
    expect(note).not.toContain("ignore");
  });
  it.each([
    ["link_sem_internet", "D3"],
    ["falha_controladora", "D4"],
    ["normalizado", "OK"],
  ])(
    "transcribes %s/%s without invented tests or diagnoses",
    (status, outcome) => {
      const event = validateAccaEvent({
        ...accaEvent,
        status,
        desfecho_n1: outcome,
      });
      const note = technicalNote(event);
      expect(note).toContain(`Status informado pela ACCA: ${status}`);
      expect(note).toContain(`Desfecho N1 informado: ${outcome}`);
      expect(note).toContain(accaEvent.resumo);
      expect(note).toContain(accaEvent.conclusao);
      expect(note).not.toMatch(
        /LOS|ping|velocidade|visita técnica|resolvido|encerrado/i,
      );
    },
  );
});
