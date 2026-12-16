// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/sandbox/runtime/session.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { posix } from "node:path";
import { WORKSPACE_ROOT } from "../workspace-types.js";
import { getConnectionFastPaths, withSessionFastPaths, } from "./internal-shell.js";
import { emitSandboxLifecycle } from "./lifecycle.js";
import { bufferToStream, streamToBuffer } from "./stream-utils.js";
const MAX_INTERNAL_COMMAND_OUTPUT_BYTES = 4 * 1024 * 1024;
/**
 * Tells agent-aware CLIs (such as `vercel`) that an automated agent runs
 * the command, so they skip interactive prompts. Providers apply it beneath
 * environment-level and per-call env so authors can override it.
 */
export const SANDBOX_AGENT_ENV = { AI_AGENT: "eve" };
export function createConnectionSession(connection, cacheScope) {
    const evict = (paths) => {
        if (cacheScope !== undefined) {
            emitSandboxLifecycle({ kind: "mutated", sessionId: cacheScope, ...(paths && { paths }) });
        }
    };
    const workspaceRoot = connection.workspaceRoot ?? WORKSPACE_ROOT;
    if (!posix.isAbsolute(workspaceRoot)) {
        throw new Error(`Sandbox connection workspaceRoot must be an absolute path, but received "${workspaceRoot}".`);
    }
    const resolveSandboxPath = (path) => posix.resolve(workspaceRoot, path);
    async function read(options) {
        return await connection.readFile({
            signal: options.signal,
            path: resolveSandboxPath(options.path),
        });
    }
    async function readBytes(options) {
        const content = await read(options);
        if (content === null)
            return null;
        return ArrayBuffer.isView(content) ? Buffer.from(content) : await streamToBuffer(content);
    }
    async function writeFiles(options) {
        const files = options.files.map((file) => ({
            content: file.content,
            path: resolveSandboxPath(file.path),
        }));
        try {
            await connection.writeFiles({ signal: options.signal, files });
        }
        finally {
            evict(files.map((file) => file.path));
        }
    }
    async function write(options, content) {
        await writeFiles({ signal: options.signal, files: [{ content, path: options.path }] });
    }
    function trackSpawnedProcess(process) {
        if (cacheScope === undefined)
            return process;
        return {
            ...(process.pid !== undefined && { pid: process.pid }),
            ...(process.stdin !== undefined && { stdin: process.stdin }),
            async kill() {
                try {
                    await process.kill();
                }
                finally {
                    evict();
                }
            },
            stderr: process.stderr,
            stdout: process.stdout,
            async wait() {
                try {
                    return await process.wait();
                }
                finally {
                    evict();
                }
            },
        };
    }
    async function rawSpawn(options) {
        const process = await connection.spawn({
            signal: options.signal,
            stdin: options.stdin,
            command: options.command,
            env: options.env ?? {},
            workingDirectory: resolveSandboxPath(options.workingDirectory ?? "."),
        });
        if (options.stdin === true && process.stdin === undefined) {
            await Promise.resolve(process.kill()).catch(() => undefined);
            throw new Error("This sandbox provider does not support `stdin` on spawn.");
        }
        return process;
    }
    async function spawnMutating(start) {
        evict();
        try {
            return trackSpawnedProcess(await start());
        }
        finally {
            evict();
        }
    }
    const fastPaths = getConnectionFastPaths(connection);
    const session = {
        resolvePath: resolveSandboxPath,
        async run(options) {
            evict();
            try {
                if (fastPaths?.runLogin !== undefined) {
                    return await fastPaths.runLogin({
                        command: options.command,
                        env: options.env ?? {},
                        signal: options.signal,
                        workingDirectory: resolveSandboxPath(options.workingDirectory ?? "."),
                    });
                }
                return await runSpawnedCommand(rawSpawn, options);
            }
            finally {
                evict();
            }
        },
        spawn: (options) => spawnMutating(() => rawSpawn(options)),
        async readFile(options) {
            const content = await read(options);
            if (content === null || !ArrayBuffer.isView(content))
                return content;
            return bufferToStream(new Uint8Array(content.buffer, content.byteOffset, content.byteLength));
        },
        readBinaryFile: (options) => readBytes(options),
        async readTextFile(options) {
            validateReadTextFileOptions(options);
            const content = await readBytes(options);
            if (content === null)
                return null;
            return applyLineRange(decodeBytes(content, options.encoding ?? "utf-8"), options);
        },
        async writeFile(options) {
            await write(options, await streamToBuffer(options.content));
        },
        async writeBinaryFile(options) {
            await write(options, Buffer.from(options.content));
        },
        async writeTextFile(options) {
            const encoding = (options.encoding ?? "utf-8");
            await write(options, Buffer.from(options.content, encoding));
        },
        writeFiles,
        async removePath(options) {
            const path = resolveSandboxPath(options.path);
            try {
                await connection.removePath({
                    signal: options.signal,
                    force: options.force,
                    path,
                    recursive: options.recursive,
                });
            }
            finally {
                evict([path]);
            }
        },
    };
    const extensions = connection.extensions ?? {};
    const collisions = Object.keys(extensions).filter((key) => Object.hasOwn(session, key) || key === "delete" || key === "stop");
    if (collisions.length > 0) {
        throw new Error(`Sandbox connection extensions cannot replace the session members eve provides: ${collisions.join(", ")}. Rename them.`);
    }
    const combined = { ...extensions, ...session };
    const connectionJobsRoot = fastPaths?.jobsRoot;
    const connectionRunFast = fastPaths?.runFast;
    const connectionSkillsRoot = fastPaths?.skillsRoot;
    const connectionSpawnBounded = fastPaths?.spawnBounded;
    const connectionWriteCanonicalFiles = fastPaths?.writeCanonicalFiles;
    if (connectionJobsRoot !== undefined && !posix.isAbsolute(connectionJobsRoot)) {
        throw new Error(`Sandbox connection jobsRoot must be an absolute path, but received "${connectionJobsRoot}".`);
    }
    if (connectionSkillsRoot !== undefined && !posix.isAbsolute(connectionSkillsRoot)) {
        throw new Error(`Sandbox connection skillsRoot must be an absolute path, but received "${connectionSkillsRoot}".`);
    }
    withSessionFastPaths(combined, {
        ...(connectionJobsRoot !== undefined && { jobsRoot: connectionJobsRoot }),
        runFast: async (options) => {
            const mutates = options.readOnly !== true;
            if (mutates)
                evict();
            try {
                if (connectionRunFast !== undefined) {
                    const result = await connectionRunFast({
                        command: options.command,
                        env: options.env ?? {},
                        signal: options.signal,
                        workingDirectory: resolveSandboxPath(options.workingDirectory ?? "."),
                    });
                    if (options.maxOutputBytes !== undefined) {
                        const maxBytes = resolveInternalMaxOutputBytes(options.maxOutputBytes);
                        if (Buffer.byteLength(result.stdout) > maxBytes ||
                            Buffer.byteLength(result.stderr) > maxBytes) {
                            throw new Error(`Sandbox internal command output exceeded the ${maxBytes}-byte limit.`);
                        }
                    }
                    return result;
                }
                return await runSpawnedCommand(rawSpawn, options, resolveInternalMaxOutputBytes(options.maxOutputBytes));
            }
            finally {
                if (mutates)
                    evict();
            }
        },
        ...(connectionSkillsRoot !== undefined && { skillsRoot: connectionSkillsRoot }),
        ...(connectionSpawnBounded !== undefined && {
            spawnBounded: (options) => spawnMutating(() => connectionSpawnBounded({
                command: options.command,
                env: options.env ?? {},
                signal: options.signal,
                workingDirectory: resolveSandboxPath(options.workingDirectory ?? "."),
            })),
        }),
        ...(connectionWriteCanonicalFiles !== undefined && {
            writeCanonicalFiles: async (options) => {
                try {
                    await connectionWriteCanonicalFiles({
                        files: options.files,
                        signal: options.signal,
                    });
                }
                finally {
                    const paths = options.files.map((file) => file.path);
                    if (options.evictPaths !== undefined) {
                        for (const path of options.evictPaths) {
                            paths.push(resolveSandboxPath(path));
                        }
                    }
                    evict(paths);
                }
            },
        }),
    });
    return combined;
}
function resolveInternalMaxOutputBytes(requested) {
    if (requested === undefined)
        return MAX_INTERNAL_COMMAND_OUTPUT_BYTES;
    return Math.min(Math.max(1, Math.floor(requested)), MAX_INTERNAL_COMMAND_OUTPUT_BYTES);
}
async function runSpawnedCommand(spawn, options, maxOutputBytes) {
    const process = await spawn(options);
    let overflowed = false;
    const onOverflow = maxOutputBytes === undefined
        ? undefined
        : () => {
            if (overflowed)
                return;
            overflowed = true;
            void Promise.resolve(process.kill()).catch(() => undefined);
        };
    const [stdout, stderr, { exitCode }] = await Promise.all([
        collectStreamToString(process.stdout, maxOutputBytes, onOverflow),
        collectStreamToString(process.stderr, maxOutputBytes, onOverflow),
        process.wait(),
    ]);
    if (overflowed) {
        throw new Error(`Sandbox internal command output exceeded the ${maxOutputBytes}-byte limit.`);
    }
    return { exitCode, stderr, stdout };
}
async function collectStreamToString(stream, maxBytes, onOverflow) {
    const buf = await streamToBuffer(stream, maxBytes === undefined ? undefined : { maxBytes, onOverflow });
    return new TextDecoder().decode(buf);
}
function validateReadTextFileOptions(options) {
    const { startLine, endLine } = options;
    if (startLine !== undefined && (!Number.isInteger(startLine) || startLine < 1)) {
        throw new Error("startLine must be a positive integer (1-based).");
    }
    if (endLine !== undefined && (!Number.isInteger(endLine) || endLine < 1)) {
        throw new Error("endLine must be a positive integer (1-based).");
    }
    if (startLine !== undefined && endLine !== undefined && startLine > endLine) {
        throw new Error("startLine must not be greater than endLine.");
    }
}
function splitLinesPreservingEndings(content) {
    const lines = [];
    let start = 0;
    for (let i = 0; i < content.length; i++) {
        if (content[i] === "\r") {
            if (i + 1 < content.length && content[i + 1] === "\n") {
                lines.push(content.slice(start, i + 2));
                start = i + 2;
                i++;
            }
            else {
                lines.push(content.slice(start, i + 1));
                start = i + 1;
            }
        }
        else if (content[i] === "\n") {
            lines.push(content.slice(start, i + 1));
            start = i + 1;
        }
    }
    if (start < content.length) {
        lines.push(content.slice(start));
    }
    return lines;
}
function applyLineRange(content, options) {
    if (options.startLine === undefined && options.endLine === undefined) {
        return content;
    }
    const lines = splitLinesPreservingEndings(content);
    const totalLines = lines.length;
    const startLine = options.startLine ?? 1;
    const endLine = Math.min(options.endLine ?? totalLines, totalLines);
    if (startLine > totalLines) {
        return "";
    }
    return lines.slice(startLine - 1, endLine).join("");
}
function decodeBytes(buf, encoding) {
    if (encoding === "utf-8" || encoding === "utf8") {
        return new TextDecoder("utf-8", { fatal: true }).decode(buf);
    }
    return Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength).toString(encoding);
}
