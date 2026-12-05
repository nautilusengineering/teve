// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/execution/sandbox/stream-utils.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export async function streamToBuffer(stream) {
    const chunks = [];
    for await (const chunk of stream) {
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}
export function bufferToStream(buf) {
    return new ReadableStream({
        start(controller) {
            controller.enqueue(buf);
            controller.close();
        },
    });
}
