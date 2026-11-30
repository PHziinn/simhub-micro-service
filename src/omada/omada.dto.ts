import { ApiProperty } from "@nestjs/swagger";
import { EquipmentStatus } from "./omada.module";

export class OmadaStatusDto {
  @ApiProperty({ example: "20260091481" }) ticket!: string;
  @ApiProperty({ example: "22040455" }) inep!: string;
  @ApiProperty({ type: String, nullable: true, example: "Nao_Normalizado" })
  status_omada!: string | null;
  @ApiProperty({ type: String, nullable: true, example: "Conectada" })
  status_geral!: string | null;
  @ApiProperty({
    enum: ["ONLINE", "OFFLINE", "PARTIAL", "UNKNOWN"],
    description:
      "Disponibilidade dos equipamentos cadastrados; não comprova acesso à internet.",
  })
  equipment_status!: EquipmentStatus;
  @ApiProperty({
    type: "object",
    nullable: true,
    properties: Object.fromEntries(
      ["gwOnline", "gwTotal", "apOnline", "apTotal", "swOnline", "swTotal"].map(
        (key) => [key, { type: "integer", minimum: 0 }],
      ),
    ),
  })
  omada_resumo!: object | null;
  @ApiProperty({
    description:
      "Sincronização ausente, inválida, futura ou mais antiga que OMADA_STATUS_MAX_AGE_MS.",
  })
  stale!: boolean;
  @ApiProperty({
    type: String,
    format: "date-time",
    nullable: true,
    description:
      "sincronizado_em; fallback para updated_at apenas como metadado, sem comprovar frescor.",
  })
  source_updated_at!: string | null;
  @ApiProperty({
    format: "date-time",
    description:
      "Horário desta resposta, não o horário de coleta dos equipamentos.",
  })
  consulted_at!: string;
}
