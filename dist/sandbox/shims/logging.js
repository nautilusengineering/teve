let sink = () => console;
export function setLogSink(logger) {
    sink = logger;
}
export function createLogger(namespace) {
    const write = (level) => (message, fields = {}) => {
        const meta = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, value instanceof Error ? value.message : value]));
        sink()[level](`[teve:${namespace}] ${message}`, meta);
    };
    return { debug: write("debug"), info: write("info"), warn: write("warn"), error: write("error") };
}
export const createErrorId = () => Math.random().toString(36).slice(2, 10);
export function logError(logger, message, error, fields = {}) {
    const errorId = createErrorId();
    logger.error(message, { ...fields, error, errorId });
    return errorId;
}
export function formatErrorHint(event) {
    const details = event.details;
    const name = typeof details?.name === "string" && details.name !== "" ? details.name : undefined;
    const message = (event.message ?? "").trim();
    const short = message.length > 160 ? `${message.slice(0, 159).trimEnd()}…` : message;
    if (name && short)
        return ` (${name}: ${short})`;
    if (name)
        return ` (${name})`;
    return short ? ` (${short})` : "";
}
