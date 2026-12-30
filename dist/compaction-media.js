import { toolMediaHandle } from "./tool-media-ref.js";
import { estimateMediaTokens, readImageDimensions } from "./vendor/eve/shared/attachments/media-metadata.js";
import { decodeSandboxRef, inlinesSandboxRefAsBytes, SANDBOX_URL_SCHEME } from "./vendor/eve/shared/attachments/sandbox-refs.js";
import { isObject } from "./vendor/eve/shared/guards.js";
const HEADER_BASE64_CHARS = 96 * 1024;
const REMOTE_URL = /^https?:\/\//i;
const BASE64_DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function decodeBase64(value) {
    const digits = value.replace(/=+$/, "").replace(/-/g, "+").replace(/_/g, "/");
    const bytes = new Uint8Array(Math.floor(digits.length * 3 / 4));
    let bits = 0;
    let buffer = 0;
    let length = 0;
    for (const digit of digits) {
        const code = BASE64_DIGITS.indexOf(digit);
        if (code < 0)
            throw new Error("Invalid base64 data.");
        buffer = (buffer << 6 | code) & 0xffffff;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            bytes[length++] = buffer >> bits & 0xff;
        }
    }
    return bytes;
}
export function estimateFilePartTokens(part) {
    const { data, image, mediaType, type } = part;
    if (type === "image" && image !== undefined) {
        return estimateFileDataTokens(image, typeof mediaType === "string" ? mediaType : "image/*");
    }
    if ((type !== "file" && type !== "media") || typeof mediaType !== "string")
        return undefined;
    return estimateFileDataTokens(data, mediaType);
}
function estimateFileDataTokens(data, mediaType) {
    if (isObject(data) && typeof data.type === "string") {
        if (data.type === "data")
            return estimateInlineTokens(data.data, mediaType);
        if (data.type === "url")
            return estimateUrlTokens(data.url, mediaType);
        if (data.type !== "reference")
            return undefined;
        const size = positiveInteger(data.size);
        if (toolMediaHandle({ type: "file", data }) !== undefined && size !== undefined) {
            return estimateMediaTokens({
                mediaType,
                size,
                width: positiveInteger(data.width),
                height: positiveInteger(data.height),
                pages: positiveInteger(data.pages),
            });
        }
        return estimateRemoteTokens(mediaType);
    }
    if (data instanceof URL || (typeof data === "string" &&
        (REMOTE_URL.test(data) || data.startsWith(SANDBOX_URL_SCHEME)))) {
        return estimateUrlTokens(data, mediaType);
    }
    return estimateInlineTokens(data, mediaType);
}
function positiveInteger(value) {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}
function estimateUrlTokens(data, mediaType) {
    const url = data instanceof URL ? data.href : data;
    if (typeof url === "string" && url.startsWith(SANDBOX_URL_SCHEME)) {
        try {
            const ref = decodeSandboxRef(url);
            return inlinesSandboxRefAsBytes(ref) ? estimateMediaTokens(ref) : undefined;
        }
        catch {
            return undefined;
        }
    }
    return estimateRemoteTokens(mediaType);
}
function estimateRemoteTokens(mediaType) {
    return mediaType.startsWith("image/") ? estimateMediaTokens({ mediaType, size: 0 }) : undefined;
}
function estimateInlineTokens(data, mediaType) {
    const image = mediaType.startsWith("image/");
    if (typeof data === "string") {
        if (REMOTE_URL.test(data))
            return estimateRemoteTokens(mediaType);
        const base64 = data.startsWith("data:") ? data.slice(data.indexOf(",") + 1) : data;
        const size = Math.floor(base64.length * 3 / 4);
        if (!image)
            return estimateMediaTokens({ mediaType, size });
        try {
            const header = decodeBase64(base64.slice(0, HEADER_BASE64_CHARS));
            return estimateMediaTokens({ ...readImageDimensions(header), mediaType, size });
        }
        catch {
            return estimateRemoteTokens(mediaType);
        }
    }
    if (!(data instanceof Uint8Array) && !(data instanceof ArrayBuffer))
        return undefined;
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    return estimateMediaTokens({
        ...(image && readImageDimensions(bytes)),
        mediaType,
        size: bytes.byteLength,
    });
}
