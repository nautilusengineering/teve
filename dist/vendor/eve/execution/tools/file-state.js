// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/execution/tools/file-state.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { ContextKey } from "../../context/key.js";
export const ReadFileStateKey = new ContextKey("eve.readFile");
export function normalizeModelPath(path) {
    return posix.normalize(path);
}
export function buildReadFileTargetKey(normalizedPath) {
    return normalizedPath;
}
export function createReadFileStamp(input) {
    const hash = createHash("sha256").update(input.content, "utf8").digest("hex");
    return {
        byteLength: Buffer.byteLength(input.content, "utf8"),
        contentHash: hash,
        filePath: input.filePath,
    };
}
export function setReadFileStamp(ctx, targetKey, stamp) {
    const state = ctx.ensure(ReadFileStateKey, () => ({ byTarget: {} }));
    ctx.set(ReadFileStateKey, {
        byTarget: { ...state.byTarget, [targetKey]: stamp },
    });
}
