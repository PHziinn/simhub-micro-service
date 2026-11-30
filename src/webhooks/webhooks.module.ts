import {
  Body,
  ConflictException,
  Controller,
  HttpCode,
  Injectable,
  Module,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiHeader,
  ApiOperation,
  ApiProperty,
  ApiSecurity,
  ApiTags,
} from "@nestjs/swagger";
import { IsISO8601, IsString, Matches, MaxLength } from "class-validator";
import { createHash } from "node:crypto";
import { PrismaService } from "../database/prisma.service";
import { WebhookSignatureGuard } from "./webhook-signature.guard";

// This is the microservice's inbound contract, not an invented SimHub endpoint.
export class AccaEventDto {
  @ApiProperty()
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,128}$/)
  eventId!: string;
  @ApiProperty({ example: "n1.atendimento.atualizado" })
  @IsString()
  @Matches(/^[a-zA-Z0-9._-]{1,80}$/)
  type!: string;
  @ApiProperty({ example: "1183" })
  @IsString()
  @Matches(/^[1-9]\d{0,14}$/)
  ticketId!: string;
  @ApiProperty({ example: "2026-11-30T12:00:00Z" })
  @IsISO8601({ strict: true })
  @MaxLength(40)
  occurredAt!: string;
}

@Injectable()
export class WebhooksService {
  constructor(private readonly prisma: PrismaService) {}
  async receive(body: AccaEventDto) {
    const occurredAt = new Date(body.occurredAt);
    const payloadHash = createHash("sha256")
      .update(
        JSON.stringify([body.type, body.ticketId, occurredAt.toISOString()]),
      )
      .digest("hex");
    try {
      const event = await this.prisma.integrationEvent.create({
        data: {
          source: "ACCA",
          eventId: body.eventId,
          type: body.type,
          ticketId: body.ticketId,
          occurredAt,
          payloadHash,
        },
      });
      return {
        receiptId: event.id,
        status: "RECEIVED" as const,
        duplicate: false,
      };
    } catch (error) {
      if ((error as { code?: string }).code !== "P2002") throw error;
      const event = await this.prisma.integrationEvent.findUniqueOrThrow({
        where: { source_eventId: { source: "ACCA", eventId: body.eventId } },
      });
      if (event.payloadHash !== payloadHash)
        throw new ConflictException(
          "Identificador de evento reutilizado com conteúdo diferente",
        );
      return {
        receiptId: event.id,
        status: "RECEIVED" as const,
        duplicate: true,
      };
    }
  }
}

@ApiTags("Webhooks")
@ApiSecurity("acca-key")
@Controller("webhooks/acca")
@UseGuards(WebhookSignatureGuard)
export class WebhooksController {
  constructor(private readonly service: WebhooksService) {}
  @Post()
  @HttpCode(202)
  @ApiOperation({
    summary:
      "Persistir recebimento de evento ACCA; não executa ações no SimHub",
  })
  @ApiHeader({
    name: "x-acca-timestamp",
    required: true,
    description: "Unix timestamp em segundos; tolerância de 5 minutos",
  })
  @ApiHeader({
    name: "x-acca-signature",
    required: true,
    description:
      "sha256=<hex de HMAC-SHA256(timestamp + ponto + corpo original)>",
  })
  receive(@Body() body: AccaEventDto) {
    return this.service.receive(body);
  }
}

@Module({
  controllers: [WebhooksController],
  providers: [WebhooksService, WebhookSignatureGuard],
})
export class WebhooksModule {}
