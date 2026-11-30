import {
  BadRequestException,
  BadGatewayException,
  Body,
  ConflictException,
  Controller,
  Injectable,
  Module,
  Param,
  Post,
} from "@nestjs/common";
import {
  ApiCreatedResponse,
  ApiBadRequestResponse,
  ApiBadGatewayResponse,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiUnauthorizedResponse,
  ApiServiceUnavailableResponse,
  ApiOperation,
  ApiProperty,
  ApiSecurity,
  ApiTags,
} from "@nestjs/swagger";
import { IsString, Matches, MaxLength, MinLength } from "class-validator";
import { createHash } from "node:crypto";
import { PrismaService } from "../database/prisma.service";
import { SimHubClient } from "../simhub/simhub.client";
import { SimHubModule } from "../simhub/simhub.module";
import { ChamadosModule, ChamadosService } from "../chamados/chamados.module";
import { TicketParamsDto } from "../chamados/chamados.dto";
import { QueryCache, SimHubQueryModule } from "../simhub/simhub-query.module";

export class AddNoteDto {
  @ApiProperty({
    maxLength: 10000,
    example: "Tentativa de contato sem retorno.",
  })
  @IsString()
  @MinLength(1)
  @MaxLength(10000)
  @Matches(/\S/)
  nota!: string;

  @ApiProperty({
    description: "Chave única da operação, gerenciada pelo microserviço",
    example: "identificador-unico",
    minLength: 1,
    maxLength: 128,
  })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,128}$/)
  idempotency_key!: string;
}

export class NoteReceiptDto {
  @ApiProperty() operationId!: string;
  @ApiProperty({ enum: ["SUCCEEDED"] }) status!: "SUCCEEDED";
  @ApiProperty() duplicate!: boolean;
}

@Injectable()
export class NotasService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly client: SimHubClient,
    private readonly chamados: ChamadosService,
    private readonly cache: QueryCache,
  ) {}
  async add(ticketId: string, body: AddNoteDto): Promise<NoteReceiptDto> {
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(ticketId))
      throw new BadRequestException("Ticket inválido");
    const chamado: Record<string, unknown> =
      await this.chamados.byTicket(ticketId);
    const id = chamado.id;
    if (!(
      (typeof id === "number" && Number.isSafeInteger(id) && id > 0) ||
      (typeof id === "string" && /^[1-9]\d*$/.test(id))
    ))
      throw new BadGatewayException("ID interno do chamado inválido");
    if (
      typeof body.nota !== "string" ||
      !/\S/.test(body.nota) ||
      body.nota.length > 10000
    )
      throw new BadRequestException("Nota inválida");
    const key = body.idempotency_key;
    if (typeof key !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(key))
      throw new BadRequestException("idempotency_key inválida");
    const requestHash = createHash("sha256")
      .update(JSON.stringify([ticketId, body.nota]))
      .digest("hex");
    let operation;
    try {
      operation = await this.prisma.noteOperation.create({
        data: { key, ticketId, requestHash },
      });
    } catch (error) {
      if ((error as { code?: string }).code !== "P2002") throw error;
      const existing = await this.prisma.noteOperation.findUniqueOrThrow({
        where: { key },
      });
      if (existing.requestHash !== requestHash)
        throw new ConflictException("Chave reutilizada com conteúdo diferente");
      if (existing.status !== "SUCCEEDED")
        throw new ConflictException(
          "Operação pendente ou incerta; requer reconciliação",
        );
      return {
        operationId: existing.id,
        status: "SUCCEEDED" as const,
        duplicate: true,
      };
    }
    try {
      await this.client.request<unknown>("POST", `chamados/${id}/notas`, {
        data: { nota: body.nota },
      });
      await this.prisma.noteOperation.update({
        where: { id: operation.id },
        data: { status: "SUCCEEDED" },
      });
    } catch (error) {
      // Never retry an ambiguous write. A crash leaves PENDING, which is also blocked.
      await this.prisma.noteOperation
        .update({ where: { id: operation.id }, data: { status: "UNCERTAIN" } })
        .catch(() => undefined);
      throw error;
    }
    this.cache.clear();
    return {
      operationId: operation.id,
      status: "SUCCEEDED" as const,
      duplicate: false,
    };
  }
}

@ApiTags("Notas")
@ApiSecurity("acca-key")
@Controller("chamados/:ticket/notas")
export class NotasController {
  constructor(private readonly service: NotasService) {}
  @Post()
  @ApiOperation({
    summary: "Adicionar nota ao chamado com idempotência persistida",
  })
  @ApiCreatedResponse({ type: NoteReceiptDto })
  @ApiBadRequestResponse({ description: "Ticket, nota ou chave inválida" })
  @ApiUnauthorizedResponse({ description: "API Key ausente ou inválida" })
  @ApiBadGatewayResponse({
    description: "Falha na comunicação com SimHub ou ID interno inválido",
  })
  @ApiServiceUnavailableResponse({
    description: "Consulta ou autenticação SimHub indisponível",
  })
  @ApiNotFoundResponse({
    description: "Chamado fora do escopo autorizado ou inexistente",
  })
  @ApiConflictResponse({
    description:
      "Chave divergente ou operação pendente/incerta; requer reconciliação",
  })
  add(@Param() params: TicketParamsDto, @Body() body: AddNoteDto) {
    return this.service.add(params.ticket, body);
  }
}

@Module({
  imports: [SimHubModule, ChamadosModule, SimHubQueryModule],
  controllers: [NotasController],
  providers: [NotasService],
})
export class NotasModule {}
