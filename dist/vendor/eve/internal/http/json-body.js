export async function readJsonBody(request, maxBytes) {
    const body = request.body;
    if (body === null)
        return { kind: "empty" };
    const declaredLength = Number(request.headers.get("content-length"));
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        await body.cancel().catch(() => { });
        return { kind: "too-large" };
    }
    const reader = body.getReader();
    const chunks = [];
    let size = 0;
    try {
        while (true) {
            const chunk = await reader.read();
            if (chunk.done)
                break;
            size += chunk.value.byteLength;
            if (size > maxBytes) {
                await reader.cancel().catch(() => { });
                return { kind: "too-large" };
            }
            chunks.push(chunk.value);
        }
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.byteLength;
        }
        return { kind: "json", value: JSON.parse(new TextDecoder().decode(bytes)) };
    }
    catch {
        return { kind: "invalid-json" };
    }
}
