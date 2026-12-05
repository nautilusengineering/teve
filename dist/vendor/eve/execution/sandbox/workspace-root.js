// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/execution/sandbox/workspace-root.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { shellQuote } from "./shell-quote.js";
const MAX_ERROR_DETAIL_CHARS = 2_000;
async function sandboxRealPath(sandbox, path, label, abortSignal) {
    const result = await sandbox.run({
        signal: abortSignal,
        command: `realpath -e -z -- ${shellQuote(path)}`,
    });
    if (result.exitCode !== 0) {
        const detail = result.stderr.trim() || result.stdout.trim() || "no command output";
        throw new Error(`${label} could not be resolved: ${detail.slice(0, MAX_ERROR_DETAIL_CHARS)}`);
    }
    const realPath = result.stdout.endsWith("\0") ? result.stdout.slice(0, -1) : result.stdout;
    if (realPath.length === 0 || realPath.includes("\0")) {
        throw new Error(`${label} returned an invalid realpath`);
    }
    return realPath;
}
export async function resolveInWorkspace(sandbox, path, label, abortSignal) {
    const workspace = await sandboxRealPath(sandbox, sandbox.resolvePath(""), "sandbox workspace", abortSignal);
    if (path === undefined)
        return { path: workspace, workspace };
    const real = await sandboxRealPath(sandbox, path, label, abortSignal);
    const inside = workspace === "/" || real === workspace || real.startsWith(`${workspace}/`);
    if (!inside)
        throw new Error(`${label} resolves outside the workspace ${workspace}: ${real}`);
    return { path: real, workspace };
}
