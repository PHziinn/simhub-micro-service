import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from "class-validator";
import { PaginationDto } from "../common/pagination.dto";

export class ChamadosQueryDto extends PaginationDto {
  @ApiPropertyOptional({
    description: "INEP exato da escola autorizada",
    pattern: "^\\d{8}$",
  })
  @IsOptional()
  @Matches(/^\d{8}$/)
  inep?: string;

  @ApiPropertyOptional({
    description: "Identificador exato do analista",
    pattern: "^[1-9]\\d*$",
  })
  @IsOptional()
  @Matches(/^[1-9]\d{0,19}$/)
  analista_id?: string;

  @ApiPropertyOptional({ description: "Ticket exato (não é o id interno)" })
  @IsOptional()
  @Matches(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/)
  ticket?: string;

  @ApiPropertyOptional({ description: "Valor exato de status_geral" })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  status?: string;
}

export class TicketParamsDto {
  @ApiProperty({ description: "Ticket exato do chamado" })
  @Matches(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/)
  ticket!: string;
}

export class ChamadoDto {
  @ApiPropertyOptional({ oneOf: [{ type: "integer" }, { type: "string" }] })
  id?: string | number;
  @ApiPropertyOptional() ticket?: string;
  @ApiPropertyOptional() escola_inep?: string;
  @ApiPropertyOptional() escola_nome?: string;
  @ApiPropertyOptional() cidade?: string;
  @ApiPropertyOptional() uf?: string;
  @ApiPropertyOptional() regional?: string;
  @ApiPropertyOptional() provedor?: string;
  @ApiPropertyOptional() status_eace?: string;
  @ApiPropertyOptional() status_omada?: string;
  @ApiPropertyOptional() prioridade?: string;
  @ApiPropertyOptional({
    oneOf: [{ type: "integer" }, { type: "string" }],
    nullable: true,
  })
  analista_id?: string | number | null;
  @ApiPropertyOptional({ nullable: true }) falha?: string;
  @ApiPropertyOptional({ nullable: true }) analise_inicial?: string;
  @ApiPropertyOptional({ nullable: true }) devolutiva_tecnica?: string;
  @ApiPropertyOptional({ nullable: true }) ultima_nota_texto?: string;
  @ApiPropertyOptional() status_geral?: string;
  @ApiPropertyOptional() tem_whatsapp?: boolean;
  @ApiPropertyOptional({
    type: "object",
    nullable: true,
    properties: Object.fromEntries(
      ["gwOnline", "gwTotal", "apOnline", "apTotal", "swOnline", "swTotal"].map(
        (key) => [key, { type: "number" }],
      ),
    ),
  })
  omada_resumo?: object;
  @ApiPropertyOptional({ nullable: true }) sincronizado_em?: string;
  @ApiPropertyOptional() updated_at?: string;
}

export class ChamadosPageDto {
  @ApiProperty({ type: [ChamadoDto] }) data!: ChamadoDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() totalPages!: number;
}
