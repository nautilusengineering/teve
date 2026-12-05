const FRAMEWORK_CHANNEL_KINDS = new Set(["http", "schedule", "subagent"]);
export function isInstrumentationChannelKind(kind) {
    return kind.startsWith("channel:") || FRAMEWORK_CHANNEL_KINDS.has(kind);
}
export function normalizeInstrumentationChannelKind(rawKind) {
    return rawKind !== undefined && isInstrumentationChannelKind(rawKind) ? rawKind : "unknown";
}
