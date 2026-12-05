// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/execution/sandbox/bindings/docker-cli.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { spawn, spawnSync } from "node:child_process";
import { Readable, Writable } from "node:stream";
export class DockerUnavailableError extends Error {
    hint = "Install and start Docker Desktop, OrbStack, Colima, or another runtime exposing a " +
        "Docker-compatible `docker` CLI (or point EVE_DOCKER_PATH at one, e.g. Podman). " +
        "Alternatively use the dependency-free JustBashSandbox, " +
        "VercelSandbox, or DefaultSandbox to pick by availability.";
    constructor(cause) {
        super("The Docker sandbox provider requires Docker, but the `docker` CLI was not found.", {
            cause,
        });
        this.name = "DockerUnavailableError";
    }
}
export class DockerDaemonUnavailableError extends Error {
    hint = "Start Docker Desktop (or your Docker-compatible runtime) and retry. Alternatively use " +
        "the dependency-free JustBashSandbox (installed automatically " +
        "by `eve dev`, or `pnpm add -D just-bash`), VercelSandbox, or DefaultSandbox " +
        "to pick by availability.";
    constructor(detail) {
        super("The Docker sandbox provider requires a running Docker daemon, but it is not reachable. " +
            `Docker reported: ${detail}`);
        this.name = "DockerDaemonUnavailableError";
    }
}
export async function assertDockerDaemonAvailable(cli) {
    const result = await cli.run(["version", "--format", "{{.Server.Version}}"]);
    if (result.exitCode !== 0) {
        throw new DockerDaemonUnavailableError(firstLine(result.stderr) || `exit ${result.exitCode}`);
    }
}
function resolveDockerExecutable() {
    const fromEnv = process.env.EVE_DOCKER_PATH?.trim();
    return fromEnv !== undefined && fromEnv.length > 0 ? fromEnv : "docker";
}
let cachedLinuxDockerAvailability;
export const LINUX_DOCKER_AVAILABILITY_ENV = "EVE_DEVELOPMENT_LINUX_DOCKER_AVAILABLE";
export function isLinuxDockerDaemonAvailableSync() {
    cachedLinuxDockerAvailability ??= readAdoptedAvailability() ?? probeLinuxDockerDaemonSync();
    return cachedLinuxDockerAvailability;
}
export function peekLinuxDockerDaemonAvailability() {
    return cachedLinuxDockerAvailability;
}
function readAdoptedAvailability() {
    const value = process.env[LINUX_DOCKER_AVAILABILITY_ENV];
    return value === "1" ? true : value === "0" ? false : undefined;
}
function probeLinuxDockerDaemonSync() {
    try {
        const result = spawnSync(resolveDockerExecutable(), ["version", "--format", "{{.Server.Os}}"], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
            timeout: 5_000,
            windowsHide: true,
        });
        return result.status === 0 && result.stdout.trim().toLowerCase() === "linux";
    }
    catch {
        return false;
    }
}
export function createDockerCli() {
    return {
        async run(args, options = {}) {
            throwIfAborted(options.signal);
            const child = spawn(resolveDockerExecutable(), args, {
                signal: options.signal,
                stdio: [options.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
                windowsHide: true,
            });
            const stdoutChunks = [];
            const stderrChunks = [];
            child.stdout?.on("data", (chunk) => stdoutChunks.push(chunk));
            child.stderr?.on("data", (chunk) => stderrChunks.push(chunk));
            if (options.stdin !== undefined) {
                child.stdin?.end(options.stdin);
            }
            const exitCode = await new Promise((resolve, reject) => {
                child.on("error", (error) => reject(adaptSpawnError(error)));
                child.on("close", (code) => resolve(code ?? 1));
            });
            const stdoutBytes = Buffer.concat(stdoutChunks);
            return {
                exitCode,
                stderr: Buffer.concat(stderrChunks).toString("utf8"),
                stdout: stdoutBytes.toString("utf8"),
                stdoutBytes,
            };
        },
        stream(args, options = {}) {
            throwIfAborted(options.signal);
            const child = spawn(resolveDockerExecutable(), args, {
                signal: options.signal,
                stdio: ["pipe", "pipe", "pipe"],
                windowsHide: true,
            });
            if (options.stdin !== true)
                child.stdin.end();
            const exit = new Promise((resolve, reject) => {
                child.on("error", (error) => reject(adaptSpawnError(error)));
                child.on("close", (code) => resolve(code ?? 1));
            });
            exit.catch(() => { });
            return {
                stdin: options.stdin === true
                    ? Writable.toWeb(child.stdin)
                    : undefined,
                stdout: Readable.toWeb(child.stdout),
                stderr: Readable.toWeb(child.stderr),
                async wait() {
                    return { exitCode: await exit };
                },
                async kill() {
                    child.kill("SIGKILL");
                    await exit.catch(() => { });
                },
            };
        },
    };
}
function adaptSpawnError(error) {
    if (error.code === "ENOENT") {
        return new DockerUnavailableError(error);
    }
    if (error.code === "ABORT_ERR") {
        return new DOMException("The operation was aborted.", "AbortError");
    }
    return error;
}
function throwIfAborted(signal) {
    if (signal?.aborted) {
        throw new DOMException("The operation was aborted.", "AbortError");
    }
}
function firstLine(value) {
    return value.split("\n", 1)[0]?.trim() ?? "";
}
