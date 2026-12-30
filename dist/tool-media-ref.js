export function toolMediaHandle(part) {
    if (part.type !== "file" || typeof part.data !== "object" || part.data === null)
        return undefined;
    const data = part.data;
    return data.type === "reference" && typeof data.reference?.teve === "string" ? data.reference.teve : undefined;
}
function mediaParts(messages, newest = false) {
    const refs = new Map();
    const add = (part) => {
        const handle = toolMediaHandle(part);
        if (handle === undefined)
            return;
        if (newest)
            refs.delete(handle);
        refs.set(handle, part);
    };
    for (const message of messages) {
        if (typeof message.content === "string")
            continue;
        for (const part of message.content) {
            add(part);
            if (part.type === "tool-result" && part.output.type === "content")
                part.output.value.forEach(add);
        }
    }
    return refs;
}
export function toolMediaHandles(messages) {
    return new Set(mediaParts(messages).keys());
}
export function retainToolMedia(before, after, newestLimit) {
    const refs = mediaParts(before, newestLimit !== undefined);
    if (refs.size === 0)
        return after;
    const kept = mediaParts(after);
    const dropped = [...refs].flatMap(([handle, part]) => kept.has(handle) ? [] : [part]);
    const missing = newestLimit === undefined ? dropped.slice(0, 16) : dropped.slice(-newestLimit);
    if (missing.length === 0)
        return after;
    return [
        ...after.slice(0, 2),
        { role: "user", content: [{ type: "text", text: "Files retained from earlier tool results:" }, ...missing] },
        ...after.slice(2),
    ];
}
export function artifactLabel(part) {
    return `Tool file ${part.filename ?? "without a name"} (${part.mediaType})`;
}
const CLAUDE_IMAGE = /Tool image \((image\/[a-z]+)\) stored as ([a-f0-9]{64})\./;
const CLAUDE_IMAGE_LINE = new RegExp(`^${CLAUDE_IMAGE.source}$`);
const CLAUDE_IMAGES = new RegExp(CLAUDE_IMAGE.source, "g");
export const claudeImageMarker = (handle, mediaType) => `Tool image (${mediaType}) stored as ${handle}.`;
export function parseClaudeImageMarker(text) {
    const [, mediaType, handle] = CLAUDE_IMAGE_LINE.exec(text) ?? [];
    return mediaType === undefined || handle === undefined ? undefined : { handle, mediaType };
}
export function claudeImageHandles(value) {
    return [...new Set([...(JSON.stringify(value) ?? "").matchAll(CLAUDE_IMAGES)].map((match) => match[2]))];
}
