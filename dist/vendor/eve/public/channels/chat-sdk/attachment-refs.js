export const CHAT_SDK_FILE_PROTOCOL = "chat-sdk-file:";
export function encodeChatSdkFileRef(ref) {
    const { fetchMetadata, mimeType, name, size, type, url } = ref.attachment;
    const payload = {
        adapter: ref.adapter,
        attachment: { fetchMetadata, mimeType, name, size, type, url },
    };
    const encoded = new URL(CHAT_SDK_FILE_PROTOCOL);
    encoded.searchParams.set("p", Buffer.from(JSON.stringify(payload)).toString("base64url"));
    return encoded;
}
export function parseChatSdkFileRef(url) {
    if (url.protocol !== CHAT_SDK_FILE_PROTOCOL)
        return null;
    const encoded = url.searchParams.get("p");
    if (encoded === null)
        return null;
    try {
        const ref = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
        return typeof ref.adapter === "string" && typeof ref.attachment === "object" ? ref : null;
    }
    catch {
        return null;
    }
}
