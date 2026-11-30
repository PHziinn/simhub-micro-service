import {
  CanActivate,
  ExecutionContext,
  Injectable,
  RawBodyRequest,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createHmac } from "node:crypto";
import { Request } from "express";
import { secretEquals } from "../auth/api-key.guard";

@Injectable()
export class WebhookSignatureGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<RawBodyRequest<Request>>();
    const timestamp = req.headers["x-acca-timestamp"];
    const signature = req.headers["x-acca-signature"];
    if (
      typeof timestamp !== "string" ||
      !/^\d{10}$/.test(timestamp) ||
      typeof signature !== "string" ||
      !/^sha256=[a-f0-9]{64}$/.test(signature) ||
      !req.rawBody ||
      Math.abs(Date.now() / 1000 - Number(timestamp)) > 300
    ) {
      throw new UnauthorizedException("Assinatura inválida");
    }
    const digest = createHmac(
      "sha256",
      this.config.getOrThrow<string>("ACCA_WEBHOOK_SECRET"),
    )
      .update(timestamp + ".")
      .update(req.rawBody)
      .digest("hex");
    if (!secretEquals(signature, `sha256=${digest}`))
      throw new UnauthorizedException("Assinatura inválida");
    return true;
  }
}
