export const HEARTBEAT_RECORD = { $eve: "heartbeat" };
export const LEASE_ENDED_RECORD = { $eve: "stream.lease-ended" };
export const STREAM_ENDED_RECORD = { $eve: "stream.ended" };
export function classifyRecord(value) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
        return { kind: "invalid", value };
    }
    const record = value;
    if (typeof record.$eve === "string") {
        switch (record.$eve) {
            case "progress":
                return record.progress !== null && typeof record.progress === "object"
                    ? { kind: "transport", record: { $eve: "progress", progress: record.progress } }
                    : { kind: "unknown-transport", name: record.$eve };
            case "position":
                return typeof record.next === "number" && Number.isSafeInteger(record.next)
                    ? { kind: "transport", record: { $eve: "position", next: record.next } }
                    : { kind: "unknown-transport", name: record.$eve };
            case "heartbeat":
            case "stream.lease-ended":
            case "stream.ended":
                return { kind: "transport", record: { $eve: record.$eve } };
            default:
                return { kind: "unknown-transport", name: record.$eve };
        }
    }
    if (Array.isArray(record.facts) && typeof record.at === "string") {
        return { kind: "commit", line: value };
    }
    if (record.progress !== null && typeof record.progress === "object") {
        return { kind: "progress", line: value };
    }
    return { kind: "invalid", value };
}
export function isLiveProgress(line) {
    return "$eve" in line && line.$eve === "progress";
}
export function isStoredLine(value) {
    const { kind } = classifyRecord(value);
    return kind === "commit" || kind === "progress";
}
export function encodeLine(line) {
    return `${JSON.stringify(line)}\n`;
}
export const MAX_SESSION_LINE_BYTES = 8 * 1024 * 1024;
export class SessionLineTooLargeError extends Error {
    bytes;
    constructor(bytes, limit = MAX_SESSION_LINE_BYTES) {
        super(`Session commit is ${bytes} bytes; the limit is ${limit}. ` +
            "A commit cannot be split. Reduce inline content or use a supported value reference.");
        this.name = "SessionLineTooLargeError";
        this.bytes = bytes;
    }
}
const lineEncoder = new TextEncoder();
export function encodeLineBytes(line) {
    const bytes = lineEncoder.encode(encodeLine(line));
    if (bytes.byteLength > MAX_SESSION_LINE_BYTES)
        throw new SessionLineTooLargeError(bytes.byteLength);
    return bytes;
}
