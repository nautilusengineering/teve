type LogFields = Readonly<Record<string, unknown>>;
export interface Logger {
    debug(message: string, fields?: LogFields): void;
    info(message: string, fields?: LogFields): void;
    warn(message: string, fields?: LogFields): void;
    error(message: string, fields?: LogFields): void;
}
export declare function setLogSink(logger: () => Logger): void;
export declare function createLogger(namespace: string): Logger;
export declare const createErrorId: () => string;
export declare function logError(logger: Logger, message: string, error: unknown, fields?: LogFields): string;
export declare function formatErrorHint(event: {
    readonly message?: string;
    readonly details?: unknown;
}): string;
export {};
