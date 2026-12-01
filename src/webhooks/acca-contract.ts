import { BadRequestException } from "@nestjs/common";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import schema from "./contracts/acca-callback.schema.json";

export interface AccaEvent {
  evento: "chamado.finalizado";
  evento_id: string;
  ticket: string;
  status: string;
  desfecho_n1?: "D1" | "D2" | "D3" | "D4" | "OK" | null;
  motivo: string | null;
  horario_sugerido: string | null;
  resumo: string;
  conclusao: string;
  duracao_util_segundos: number;
  duracao_total_segundos: number;
  data_abertura: string;
  data_conclusao: string;
}

// Official v2 schema, with its explicit forward-compatibility rule: unknown
// statuses are accepted and handled as inconclusivo. Unknown fields are retained
// in the receipt but never used to generate instructions or SimHub writes.
const compatibleSchema = structuredClone(schema);
Object.assign(compatibleSchema.properties.status, { type: "string" });
delete (compatibleSchema.properties.status as { enum?: unknown }).enum;
const ajv = new Ajv2020({ strict: false, allErrors: false });
addFormats(ajv);
const validate = ajv.compile(compatibleSchema);

export function validateAccaEvent(value: unknown): AccaEvent {
  if (!validate(value)) throw new BadRequestException("Payload ACCA inválido");
  const event = value as unknown as AccaEvent;
  if (!event.evento_id.trim() || !event.ticket.trim())
    throw new BadRequestException("Identificação ACCA inválida");
  return event;
}

// Pure transcription: no inferred diagnoses, tests or recommendations.
export function technicalNote(event: AccaEvent): string {
  return [
    "Retorno do atendimento N1 — ACCA",
    `Evento: ${event.evento_id}`,
    `Ticket: ${event.ticket}`,
    `Status informado pela ACCA: ${event.status}`,
    ...(!schema.properties.status.enum.includes(event.status)
      ? ["Classificação de processamento: inconclusivo (status desconhecido)"]
      : []),
    ...(event.desfecho_n1 != null
      ? [`Desfecho N1 informado: ${event.desfecho_n1}`]
      : []),
    `Abertura informada: ${event.data_abertura}`,
    `Conclusão informada: ${event.data_conclusao}`,
    `Duração útil informada (s): ${event.duracao_util_segundos}`,
    `Duração total informada (s): ${event.duracao_total_segundos}`,
    `Resumo informado pela ACCA:\n${event.resumo}`,
    `Conclusão informada pela ACCA:\n${event.conclusao}`,
    ...(event.motivo !== null ? [`Motivo informado: ${event.motivo}`] : []),
    ...(event.horario_sugerido !== null
      ? [`Horário sugerido informado: ${event.horario_sugerido}`]
      : []),
  ].join("\n\n");
}
