import { ConsoleLogger } from "@nestjs/common";

export class SafeLogger extends ConsoleLogger {
  override error(_message: unknown, ..._optionalParams: unknown[]) {
    // Nest may forward dependency initialization errors with database connection details.
    super.error({ event: "internal_error" });
  }
}
