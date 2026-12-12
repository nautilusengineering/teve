type LogFields = Readonly<Record<string, unknown>>;

export interface Logger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
}

let sink: () => Logger = () => console;

export function setLogSink(logger: () => Logger): void {
  sink = logger;
}

export function createLogger(namespace: string): Logger {
  const write =
    (level: keyof Logger) =>
    (message: string, fields: LogFields = {}): void => {
      const meta = Object.fromEntries(
        Object.entries(fields).map(([key, value]) => [key, value instanceof Error ? value.message : value])
      );
      sink()[level](`[teve:${namespace}] ${message}`, meta);
    };
  return { debug: write("debug"), info: write("info"), warn: write("warn"), error: write("error") };
}

export const createErrorId = (): string => Math.random().toString(36).slice(2, 10);

export function logError(logger: Logger, message: string, error: unknown, fields: LogFields = {}): string {
  const errorId = createErrorId();
  logger.error(message, { ...fields, error, errorId });
  return errorId;
}

export function formatErrorHint(event: { readonly message?: string; readonly details?: unknown }): string {
  const details = event.details as { name?: unknown } | null | undefined;
  const name = typeof details?.name === "string" && details.name !== "" ? details.name : undefined;
  const message = (event.message ?? "").trim();
  const short = message.length > 160 ? `${message.slice(0, 159).trimEnd()}…` : message;
  if (name && short) return ` (${name}: ${short})`;
  if (name) return ` (${name})`;
  return short ? ` (${short})` : "";
}
