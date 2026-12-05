import type { SandboxSession } from "../../shared/sandbox-session.js";
/** How long a `bash` call waits by default before it leaves the command running in the background. */
export declare const BASH_YIELD_SECONDS = 60;
/**
 * The longest a `bash` call waits. A hosted step runs a model call and its tool
 * calls in one Vercel function, which Hobby plans stop at 300 seconds, and a
 * function timeout loses the call's result, so the cap leaves room for the
 * model call, including its retries and long generations.
 */
export declare const BASH_MAX_YIELD_SECONDS = 120;
export interface BashInput {
    readonly command: string;
    readonly timeout?: number;
}
export interface BashExecutionOptions {
    readonly abortSignal?: AbortSignal;
}
interface BashStreams {
    readonly stderr: string;
    readonly stdout: string;
    readonly truncated: boolean;
}
type BashResult = (BashStreams & {
    readonly status: "completed";
    readonly exitCode: number;
}) | (BashStreams & {
    readonly status: "running";
    readonly pid: number;
    readonly outputDirectory: string;
    readonly message: string;
});
export declare function executeBashOnSandbox(sandbox: SandboxSession, args: BashInput, options?: BashExecutionOptions): Promise<BashResult>;
export {};
