// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/sandbox/runtime/bindings/vercel-read-stream.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { Readable } from "node:stream";
export function normalizeVercelReadStream(stream, release, onError) {
    if (stream === null) {
        release();
        return null;
    }
    const readable = isWebReadableStream(stream)
        ? stream
        : stream instanceof Readable
            ? Readable.toWeb(stream)
            : undefined;
    if (readable === undefined) {
        throw new TypeError("Vercel Sandbox returned an unsupported file stream.");
    }
    const reader = readable.getReader();
    const finish = () => {
        release();
        reader.releaseLock();
    };
    return new ReadableStream({
        async pull(controller) {
            try {
                const { done, value } = await reader.read();
                if (done) {
                    finish();
                    controller.close();
                }
                else {
                    controller.enqueue(value);
                }
            }
            catch (error) {
                onError?.(error);
                finish();
                controller.error(error);
            }
        },
        async cancel(reason) {
            release();
            try {
                await reader.cancel(reason);
            }
            finally {
                finish();
            }
        },
    });
}
function isWebReadableStream(value) {
    return "getReader" in value && typeof value.getReader === "function";
}
