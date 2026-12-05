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
