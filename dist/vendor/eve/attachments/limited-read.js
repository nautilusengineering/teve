// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/attachments/limited-read.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { EveAttachmentError } from "./errors.js";
export function maxBytesOf(policy) {
    return policy === "disabled" ? 0 : policy.maxBytes;
}
export async function readBoundedBytes(source, maxBytes, createOverLimitError) {
    const header = source.headers.get("content-length");
    const declared = header !== null && header.trim() !== "" ? Number(header) : Number.NaN;
    if (Number.isFinite(declared) && declared > maxBytes) {
        await source.body?.cancel();
        throw createOverLimitError(maxBytes);
    }
    if (source.body === null)
        return Buffer.alloc(0);
    const reader = source.body.getReader();
    const chunks = [];
    let received = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done)
            break;
        received += value.byteLength;
        if (received > maxBytes) {
            await reader.cancel();
            throw createOverLimitError(maxBytes);
        }
        chunks.push(value);
    }
    return Buffer.concat(chunks);
}
export async function readLimitedBytes(response, maxBytes, adapterKind) {
    return readBoundedBytes(response, maxBytes, (limit) => overLimit(limit, adapterKind));
}
export function limitedFetch(fetchImpl, maxBytes, adapterKind) {
    return async (input, init) => {
        const response = await fetchImpl(input, init);
        const declared = Number(response.headers.get("content-length") ?? Number.NaN);
        if (Number.isFinite(declared) && declared > maxBytes) {
            await response.body?.cancel();
            throw overLimit(maxBytes, adapterKind);
        }
        if (response.body === null)
            return response;
        let received = 0;
        const capped = response.body.pipeThrough(new TransformStream({
            transform(chunk, controller) {
                received += chunk.byteLength;
                if (received > maxBytes)
                    controller.error(overLimit(maxBytes, adapterKind));
                else
                    controller.enqueue(chunk);
            },
        }));
        return new Response(capped, {
            headers: response.headers,
            status: response.status,
            statusText: response.statusText,
        });
    };
}
export function assertWithinLimit(bytes, maxBytes, adapterKind) {
    if (bytes.byteLength > maxBytes)
        throw overLimit(maxBytes, adapterKind);
}
export function overLimit(maxBytes, adapterKind) {
    return new EveAttachmentError({
        adapterKind,
        kind: "resolver-threw",
        message: `it is over the ${formatMegabytes(maxBytes)} upload limit.`,
    });
}
function formatMegabytes(bytes) {
    const megabytes = bytes / (1024 * 1024);
    return `${Number.isInteger(megabytes) ? megabytes : megabytes.toFixed(1)} MB`;
}
