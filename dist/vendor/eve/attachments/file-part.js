// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/attachments/file-part.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { getKnownByteLength } from "./data.js";
import { decodeSandboxRef, isSandboxRefUrl } from "../shared/attachments/sandbox-refs.js";
import { deserializeUrlFilePart, hasInternalRefScheme, isSerializedUrlFilePart, } from "./url-refs.js";
export function describeFilePart(data, mediaType, filename) {
    if (isSandboxRefUrl(data)) {
        const ref = decodeSandboxRef(data);
        return buildFilePart({
            filename: basenameOf(filename ?? ref.path),
            mediaType: ref.mediaType,
            size: ref.size,
        });
    }
    if (isTaggedFileData(data)) {
        switch (data.type) {
            case "data":
                return buildFilePart({ filename, mediaType, size: byteLengthOf(data.data) });
            case "reference":
            case "text":
                return buildFilePart({ filename, mediaType });
            case "url":
                return buildFilePart({ filename, mediaType, url: clientUrl(data.url) });
        }
    }
    const size = byteLengthOf(data);
    if (size !== undefined)
        return buildFilePart({ filename, mediaType, size });
    return buildFilePart({ filename, mediaType, url: clientUrl(data) });
}
function buildFilePart(input) {
    const part = {
        mediaType: input.mediaType,
    };
    if (input.filename !== undefined)
        part.filename = input.filename;
    if (input.size !== undefined)
        part.size = input.size;
    if (input.url !== undefined)
        part.url = input.url;
    else
        part.unavailable = true;
    return part;
}
function isTaggedFileData(data) {
    if (data === null || typeof data !== "object")
        return false;
    const type = data.type;
    return type === "data" || type === "reference" || type === "text" || type === "url";
}
function byteLengthOf(data) {
    return getKnownByteLength(data) ?? undefined;
}
function clientUrl(data) {
    if (isSerializedUrlFilePart(data)) {
        try {
            return httpUrl(deserializeUrlFilePart(data));
        }
        catch {
            return undefined;
        }
    }
    if (data instanceof URL)
        return httpUrl(data);
    if (typeof data !== "string" || hasInternalRefScheme(data) || data.startsWith("data:")) {
        return undefined;
    }
    try {
        return httpUrl(new URL(data));
    }
    catch {
        return undefined;
    }
}
function httpUrl(url) {
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
}
function basenameOf(path) {
    const normalized = path.replaceAll("\\", "/");
    const segment = normalized.slice(normalized.lastIndexOf("/") + 1);
    return segment.length > 0 ? segment : path;
}
