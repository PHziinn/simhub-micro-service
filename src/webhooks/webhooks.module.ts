import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  HttpCode,
  Injectable,
  Module,
  Post,
  RawBodyRequest,
  Req,
  ServiceUnavailableException,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBody,
  ApiOkResponse,
  ApiHeader,
  ApiOperation,
  ApiSecurity,
  ApiTags,
} from "@nestjs/swagger";
import { createHash } from "node:crypto";
import { Request } from "express";
import { PrismaService } from "../database/prisma.service";
import { Prisma } from "../generated/prisma/client";
import { ChamadosModule } from "../chamados/chamados.module";
import { SimHubModule } from "../simhub/simhub.module";
import { SimHubQueryModule } from "../simhub/simhub-query.module";
import { validateAccaEvent } from "./acca-contract";
import schema from "./contracts/acca-callback.schema.json";
import { WebhookSignatureGuard } from "./webhook-signature.guard";
import { AccaWebhookWorker } from "./webhook.worker";

@Injectable()
export class WebhooksService {
  constructor(private readonly prisma: PrismaService) {}

  async receive(value: unknown, rawBody: Buffer) {
    const event = validateAccaEvent(value);
    const payloadHash = createHash("sha256").update(rawBody).digest("hex");
    const duplicate = (row: { id: string; payloadHash: string }) => {
      if (row.payloadHash !== payloadHash)
        throw new ConflictException(
          "Identificador de evento reutilizado com conteúdo diferente",
        );
      return { receiptId: row.id, duplicate: true };
    };
    try {
      const existing = await this.prisma.accaWebhookEvent.findUnique({
        where: { eventId: event.evento_id },
      });
      if (existing) {
        const result = duplicate(existing);
        await this.prisma.accaWebhookAudit.create({
          data: {
            jobId: existing.jobId,
            eventId: event.evento_id,
            action: "DUPLICATE_DELIVERY",
          },
        });
        return result;
      }
      return await this.prisma.$transaction(async (tx) => {
        const payload = value as Prisma.InputJsonValue;
        const job = await tx.accaWebhookJob.upsert({
          where: { ticket: event.ticket },
          update: {},
          create: { ticket: event.ticket, payload },
        });
        const receipt = await tx.accaWebhookEvent.create({
          data: {
            eventId: event.evento_id,
            ticket: event.ticket,
            payloadHash,
            rawBody: new Uint8Array(rawBody),
            payload,
            jobId: job.id,
          },
        });
        await tx.accaWebhookAudit.create({
          data: {
            jobId: job.id,
            eventId: event.evento_id,
            action: "RECEIVED",
          },
        });
        return { receiptId: receipt.id, duplicate: false };
      });
    } catch (error) {
      if (error instanceof ConflictException) throw error;
      if ((error as { code?: string }).code === "P2002") {
        const row = await this.prisma.accaWebhookEvent
          .findUnique({
            where: { eventId: event.evento_id },
          })
          .catch(() => null);
        if (row) return duplicate(row);
      }
      throw new ServiceUnavailableException(
        "Persistência do webhook indisponível",
      );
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
  @HttpCode(200)
  @ApiOkResponse({
    schema: {
      type: "object",
      required: ["receiptId", "duplicate"],
      properties: {
        receiptId: { type: "string", format: "uuid" },
        duplicate: { type: "boolean" },
      },
    },
  })
  @ApiOperation({
    summary:
      "Receber chamado.finalizado da ACCA e confirmar persistência durável",
  })
  @ApiHeader({
    name: "X-Acca-Timestamp",
    required: true,
    description: "Unix em segundos; tolerância de 300 segundos",
  })
  @ApiHeader({
    name: "X-Acca-Signature",
    required: true,
    description:
      "v1=<hex HMAC-SHA256(timestamp + ponto + corpo original)>; múltiplos v1 separados por vírgula",
  })
  @ApiHeader({ name: "X-Acca-Event", required: true })
  @ApiHeader({ name: "X-Acca-Delivery", required: true })
  @ApiHeader({ name: "X-Acca-Attempt", required: true })
  @ApiBody({ schema: schema as never })
  receive(@Body() body: unknown, @Req() req: RawBodyRequest<Request>) {
    const event = validateAccaEvent(body);
    if (
      req.headers["x-acca-event"] !== event.evento ||
      req.headers["x-acca-delivery"] !== event.evento_id ||
      typeof req.headers["x-acca-attempt"] !== "string" ||
      !/^[1-9]\d*$/.test(req.headers["x-acca-attempt"]) ||
      !req.rawBody
    )
      throw new BadRequestException("Cabeçalhos do webhook ACCA inválidos");
    return this.service.receive(body, req.rawBody);
  }
}

@Module({
  imports: [ChamadosModule, SimHubModule, SimHubQueryModule],
  controllers: [WebhooksController],
  providers: [WebhooksService, WebhookSignatureGuard, AccaWebhookWorker],
})
export class WebhooksModule {}
