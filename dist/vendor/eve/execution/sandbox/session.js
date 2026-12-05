// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/execution/sandbox/session.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { posix } from "node:path";
import { WORKSPACE_ROOT } from "../../runtime/workspace/types.js";
import { bufferToStream, streamToBuffer } from "./stream-utils.js";
/**
 * Tells agent-aware CLIs (such as `vercel`) that an automated agent runs
 * the command, so they skip interactive prompts. Providers apply it beneath
 * environment-level and per-call env so authors can override it.
 */
export const SANDBOX_AGENT_ENV = { AI_AGENT: "eve" };
export function createConnectionSession(connection) {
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
    async function write(options, content) {
        await connection.writeFiles({
            signal: options.signal,
            files: [{ content, path: resolveSandboxPath(options.path) }],
        });
    }
    async function spawn(options) {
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
    const session = {
        resolvePath: resolveSandboxPath,
        async run(options) {
            const process = await spawn(options);
            const [stdout, stderr, { exitCode }] = await Promise.all([
                collectStreamToString(process.stdout),
                collectStreamToString(process.stderr),
                process.wait(),
            ]);
            return { exitCode, stderr, stdout };
        },
        spawn,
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
        async writeFiles(options) {
            await connection.writeFiles({
                signal: options.signal,
                files: options.files.map((file) => ({
                    content: file.content,
                    path: resolveSandboxPath(file.path),
                })),
            });
        },
        async removePath(options) {
            await connection.removePath({
                signal: options.signal,
                force: options.force,
                path: resolveSandboxPath(options.path),
                recursive: options.recursive,
            });
        },
    };
    const extensions = connection.extensions ?? {};
    const collisions = Object.keys(extensions).filter((key) => Object.hasOwn(session, key) || key === "delete" || key === "stop");
    if (collisions.length > 0) {
        throw new Error(`Sandbox connection extensions cannot replace the session members eve provides: ${collisions.join(", ")}. Rename them.`);
    }
    return { ...extensions, ...session };
}
async function collectStreamToString(stream) {
    const buf = await streamToBuffer(stream);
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
