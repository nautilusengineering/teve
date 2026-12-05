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
export declare function adaptMultiplexedCommandToSandboxProcess<Log extends {
    readonly data: string;
}>(input: {
    readonly abortSignal?: AbortSignal;
    readonly command: MultiplexedCommand<Log>;
    readonly getOutput: (log: Log) => OutputName;
    readonly stdin?: StdinCommand;
}): SandboxProcess;
export {};
