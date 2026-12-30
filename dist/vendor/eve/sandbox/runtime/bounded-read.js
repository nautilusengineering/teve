import { streamToBuffer } from "./stream-utils.js";
export async function readSandboxFileBounded(sandbox, path, maxBytes) {
    const stream = await sandbox.readFile({ path });
    if (stream === null)
        return null;
    let overflowed = false;
    const bytes = await streamToBuffer(stream, {
        maxBytes,
        onOverflow: () => {
            overflowed = true;
        },
    });
    return { bytes, overflowed };
}
