/**
 * Buffered result of one `docker …` invocation.
 *
 * `stdout` decodes the raw bytes as UTF-8 for the common text case;
 * `stdoutBytes` preserves the exact bytes for binary payloads (for
 * example reading a file out of a container via `cat`).
 */
export interface DockerCommandResult {
    readonly exitCode: number;
    readonly stderr: string;
    readonly stdout: string;
    readonly stdoutBytes: Buffer;
}
/**
 * Options for one buffered {@link DockerCli.run} invocation.
 */
export interface DockerRunOptions {
    readonly signal?: AbortSignal;
    readonly stdin?: Uint8Array;
}
/**
 * Handle to one streaming `docker …` invocation (e.g. `docker exec`).
 * Mirrors the AI SDK `Experimental_SandboxProcess` stream/wait/kill
 * shape so the sandbox engine can adapt it directly.
 */
export interface DockerProcess {
    readonly stdin?: WritableStream<Uint8Array>;
    readonly stdout: ReadableStream<Uint8Array>;
    readonly stderr: ReadableStream<Uint8Array>;
    wait(): Promise<{
        exitCode: number;
    }>;
    kill(): Promise<void>;
}
/**
 * Minimal Docker CLI driver the local sandbox engine runs on. A thin
 * subprocess wrapper in production; injectable so engine logic is unit
 * testable without a Docker daemon.
 */
export interface DockerCli {
    /** Runs `docker <args>` to completion, buffering stdout/stderr. */
    run(args: readonly string[], options?: DockerRunOptions): Promise<DockerCommandResult>;
    /** Spawns `docker <args>` with streaming stdout/stderr. */
    stream(args: readonly string[], options?: {
        readonly signal?: AbortSignal;
        readonly stdin?: boolean;
    }): DockerProcess;
}
export declare class DockerUnavailableError extends Error {
    readonly hint: string;
    constructor(cause?: unknown);
}
export declare class DockerDaemonUnavailableError extends Error {
    readonly hint: string;
    constructor(detail: string);
}
export declare function assertDockerDaemonAvailable(cli: DockerCli): Promise<void>;
export declare const LINUX_DOCKER_AVAILABILITY_ENV = "EVE_DEVELOPMENT_LINUX_DOCKER_AVAILABLE";
export declare function isLinuxDockerDaemonAvailableSync(): boolean;
export declare function peekLinuxDockerDaemonAvailability(): boolean | undefined;
export declare function createDockerCli(): DockerCli;
