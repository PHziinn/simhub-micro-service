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
      !/^\d+$/.test(timestamp) ||
      !Number.isSafeInteger(Number(timestamp)) ||
      typeof signature !== "string" ||
      !req.rawBody ||
      Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300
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
    // Multiple v1 signatures are sent during secret rotation. All comparisons
    // use fixed-size hashes; malformed values never reach a Buffer length check.
    const valid = signature
      .split(",")
      .map((part) => part.trim())
      .reduce(
        (accepted, part) =>
          (/^v1=[a-f0-9]{64}$/.test(part) &&
            secretEquals(part, `v1=${digest}`)) ||
          accepted,
        false,
      );
    if (!valid) throw new UnauthorizedException("Assinatura inválida");
    return true;
  }
}
