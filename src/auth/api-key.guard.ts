import {
  CanActivate,
  ExecutionContext,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Reflector } from "@nestjs/core";
import { createHash, timingSafeEqual } from "node:crypto";
import { Request } from "express";

export const Public = () => SetMetadata("public", true);
export function secretEquals(value: string, expected: string): boolean {
  return timingSafeEqual(
    createHash("sha256").update(value).digest(),
    createHash("sha256").update(expected).digest(),
  );
}

@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(
    private readonly config: ConfigService,
    private readonly reflector: Reflector,
  ) {}
  canActivate(context: ExecutionContext) {
    if (
      this.reflector.getAllAndOverride<boolean>("public", [
        context.getHandler(),
        context.getClass(),
      ])
    )
      return true;
    const value = context.switchToHttp().getRequest<Request>().headers[
      "x-api-key"
    ];
    if (
      typeof value !== "string" ||
      !secretEquals(value, this.config.getOrThrow<string>("ACCA_API_KEY"))
    ) {
      throw new UnauthorizedException("Chave de acesso inválida");
    }
    return true;
  }
}
