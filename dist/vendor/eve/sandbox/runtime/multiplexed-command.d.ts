import { Writable } from "node:stream";
import type { SandboxProcess } from "../../shared/sandbox-session.js";
type OutputName = "stderr" | "stdout";
interface MultiplexedCommand<Log extends {
    readonly data: string;
}> {
    kill(): PromiseLike<void>;
    logs(options: {
        readonly signal?: AbortSignal;
    }): AsyncIterable<Log>;
    wait(options: {
        readonly signal?: AbortSignal;
    }): PromiseLike<{
        readonly exitCode: number;
    }>;
}
interface StdinCommand {
    closeStdin(options: {
        readonly abortSignal?: AbortSignal;
    }): PromiseLike<void>;
    writeStdin(data: Uint8Array, options: {
        readonly abortSignal?: AbortSignal;
    }): PromiseLike<void>;
}
export interface StreamingCommandHandle {
    kill?(): PromiseLike<void>;
}
export interface StreamingCommandFinished extends StreamingCommandHandle {
    readonly exitCode: number;
}
export declare function adaptStreamingCommandToSandboxProcess(input: {
    readonly abortSignal?: AbortSignal;
    readonly onRelease?: () => void;
    readonly start: (streams: {
        readonly onStart: (command: StreamingCommandHandle) => void;
        readonly stderr: Writable;
        readonly stdout: Writable;
    }) => PromiseLike<StreamingCommandFinished>;
}): Promise<SandboxProcess>;
export declare function adaptMultiplexedCommandToSandboxProcess<Log extends {
    readonly data: string;
}>(input: {
    readonly abortSignal?: AbortSignal;
    readonly command: MultiplexedCommand<Log>;
    readonly getOutput: (log: Log) => OutputName;
    readonly stdin?: StdinCommand;
}): SandboxProcess;
export {};
