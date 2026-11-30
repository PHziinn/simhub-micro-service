import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Matches } from "class-validator";

export class InepParamsDto {
  @ApiProperty({
    pattern: "^\\d{8}$",
    description: "INEP da escola vinculada a chamado autorizado",
  })
  @Matches(/^\d{8}$/)
  inep!: string;
}
export class PessoaDto {
  @ApiPropertyOptional({ oneOf: [{ type: "integer" }, { type: "string" }] })
  id?: string | number;
  @ApiPropertyOptional({ nullable: true }) titulo?: string;
  @ApiPropertyOptional() nome?: string;
  @ApiProperty({
    type: String,
    nullable: true,
    example: "+5511999999999",
    description: "E.164; null quando ausente, ambíguo ou inválido",
  })
  whatsapp!: string | null;
  @ApiPropertyOptional({ nullable: true }) observacao?: string;
  @ApiPropertyOptional() ordem?: number;
}
export class ContatoDto {
  @ApiProperty() inep!: string;
  @ApiPropertyOptional() escola?: string;
  @ApiPropertyOptional() municipio?: string;
  @ApiPropertyOptional() uf?: string;
  @ApiPropertyOptional() provedor?: string;
  @ApiProperty({
    type: [PessoaDto],
    description: "Ordem original dos responsáveis no SimHub, sem reordenação",
  })
  pessoas!: PessoaDto[];
}
export class ContatosPageDto {
  @ApiProperty({ type: [ContatoDto] }) data!: ContatoDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() totalPages!: number;
}
