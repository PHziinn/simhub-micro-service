import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Logger,
} from "@nestjs/common";
import { Request, Response } from "express";

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);
  catch(error: unknown, host: ArgumentsHost) {
    const req = host.switchToHttp().getRequest<Request>();
    const res = host.switchToHttp().getResponse<Response>();
    const parserType = (error as { type?: string } | null)?.type;
    const status =
      error instanceof HttpException
        ? error.getStatus()
        : parserType === "entity.too.large"
          ? 413
          : parserType === "entity.parse.failed"
            ? 400
            : 500;
    // Never log exception objects, remote responses, headers, bodies, query strings or credentials.
    if (status === 503 && !res.hasHeader("Retry-After")) {
      const body = error instanceof HttpException ? error.getResponse() : null;
      const retryAfter =
        body && typeof body === "object" && "retryAfter" in body
          ? body.retryAfter
          : undefined;
      res.setHeader(
        "Retry-After",
        typeof retryAfter === "number" &&
          Number.isInteger(retryAfter) &&
          retryAfter > 0 &&
          retryAfter <= 300
          ? String(retryAfter)
          : "5",
      );
    }
    this.logger.warn({
      event: "http_failure",
      status,
      requestId: res.getHeader("x-request-id"),
      method: req.method,
    });
    res.status(status).json({
      statusCode: status,
      message:
        status >= 500
          ? "Serviço temporariamente indisponível"
          : "Requisição rejeitada",
      requestId: res.getHeader("x-request-id"),
    });
  }
}
