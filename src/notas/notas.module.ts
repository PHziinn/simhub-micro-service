import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Headers,
  Injectable,
  Module,
  Param,
  Post,
} from "@nestjs/common";
import {
  ApiHeader,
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
}

@Injectable()
export class NotasService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly client: SimHubClient,
  ) {}
  async add(ticketId: string, key: string | undefined, body: AddNoteDto) {
    if (!/^[1-9]\d{0,14}$/.test(ticketId))
      throw new BadRequestException("ID inválido");
    if (!key || !/^[A-Za-z0-9_-]{8,128}$/.test(key))
      throw new BadRequestException("Idempotency-Key inválida");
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
      await this.client.request<unknown>("POST", `chamados/${ticketId}/notas`, {
        data: body,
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
    return {
      operationId: operation.id,
      status: "SUCCEEDED" as const,
      duplicate: false,
    };
  }
}

@ApiTags("Notas")
@ApiSecurity("acca-key")
@Controller("chamados/:id/notas")
export class NotasController {
  constructor(private readonly service: NotasService) {}
  @Post()
  @ApiOperation({
    summary: "Adicionar nota ao chamado com idempotência persistida",
  })
  @ApiHeader({
    name: "Idempotency-Key",
    required: true,
    description: "8 a 128 caracteres: letras, números, hífen e sublinhado",
  })
  add(
    @Param("id") id: string,
    @Headers("idempotency-key") key: string | undefined,
    @Body() body: AddNoteDto,
  ) {
    return this.service.add(id, key, body);
  }
}

@Module({
  imports: [SimHubModule],
  controllers: [NotasController],
  providers: [NotasService],
})
export class NotasModule {}
