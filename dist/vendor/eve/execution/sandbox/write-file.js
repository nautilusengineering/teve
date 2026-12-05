// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/execution/sandbox/write-file.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { contextStorage, loadContext } from "../../../../sandbox/shims/context.js";
import { buildReadFileTargetKey, createReadFileStamp, normalizeModelPath, ReadFileStateKey, setReadFileStamp, } from "../tools/file-state.js";
import { resolveAbsoluteFilePath } from "./require-sandbox.js";
export function refreshReadFileStamp(filePath, before, after) {
    const ctx = contextStorage.getStore();
    if (ctx === undefined)
        return;
    const normalizedPath = normalizeModelPath(filePath);
    const targetKey = buildReadFileTargetKey(normalizedPath);
    const stored = ctx.get(ReadFileStateKey)?.byTarget[targetKey];
    const previous = createReadFileStamp({ content: before, filePath: normalizedPath });
    if (stored === undefined ||
        stored.contentHash !== previous.contentHash ||
        stored.byteLength !== previous.byteLength) {
        return;
    }
    setReadFileStamp(ctx, targetKey, createReadFileStamp({ content: after, filePath: normalizedPath }));
}
export async function executeWriteFileOnSandbox(sandbox, args) {
    const { filePath, content } = args;
    const resolvedPath = await resolveAbsoluteFilePath(sandbox, filePath);
    const ctx = loadContext();
    const normalizedPath = normalizeModelPath(resolvedPath);
    const targetKey = buildReadFileTargetKey(normalizedPath);
    const currentContent = await sandbox.readTextFile({ path: resolvedPath });
    if (currentContent === null) {
        await sandbox.writeTextFile({ content, path: resolvedPath });
        const freshStamp = createReadFileStamp({
            content,
            filePath: normalizedPath,
        });
        setReadFileStamp(ctx, targetKey, freshStamp);
        return { existed: false, path: normalizedPath };
    }
    const state = ctx.ensure(ReadFileStateKey, () => ({ byTarget: {} }));
    const storedStamp = state.byTarget[targetKey];
    if (storedStamp === undefined) {
        throw new Error(`You must read file ${filePath} before overwriting it. Use the read_file tool first.`);
    }
    const currentStamp = createReadFileStamp({
        content: currentContent,
        filePath: normalizedPath,
    });
    if (currentStamp.contentHash !== storedStamp.contentHash ||
        currentStamp.byteLength !== storedStamp.byteLength) {
        throw new Error(`File ${filePath} has been modified since it was last read. ` +
            "Please read the file again before modifying it.");
    }
    await sandbox.writeTextFile({ content, path: resolvedPath });
    const freshStamp = createReadFileStamp({
        content,
        filePath: normalizedPath,
    });
    setReadFileStamp(ctx, targetKey, freshStamp);
    return { existed: true, path: normalizedPath };
}
