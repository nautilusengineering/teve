import type { SandboxSession } from "../../shared/sandbox-session.js";
export declare const BASH_YIELD_SECONDS = 120;
export declare const BASH_MAX_YIELD_SECONDS = 120;
export declare function resolveBashYieldSeconds(yieldSeconds: number | undefined): number;
export interface BashInput {
    readonly command: string;
    readonly timeout?: number;
}
export interface BashExecutionOptions {
    readonly abortSignal?: AbortSignal;
    readonly allowTaskPromotion?: boolean;
    readonly onTimeout?: "background" | "kill";
    readonly yieldSeconds?: number;
}
interface BashStreams {
    readonly stderr: string;
    readonly stdout: string;
    readonly truncated: boolean;
}
export type BashCompletedResult = BashStreams & {
    readonly status: "completed";
    readonly exitCode: number;
};
type BashRunningResult = BashStreams & {
    readonly status: "running";
    readonly pid: number;
    readonly outputDirectory: string;
    readonly message: string;
};
type BashResult = BashCompletedResult | BashRunningResult;
export interface BashJobHandoff {
    readonly directory: string;
    readonly pid: number;
}
export declare function isBashJobHandoff(value: unknown): value is BashJobHandoff;
export declare function executeBashOnSandbox(sandbox: SandboxSession, args: BashInput, options?: BashExecutionOptions): Promise<BashResult>;
export declare function pollBashJobOnSandbox(sandbox: SandboxSession, handoff: BashJobHandoff): Promise<{
    readonly status: "running";
} | {
    readonly result: BashCompletedResult;
    readonly status: "completed";
}>;
export declare function cancelBashJobOnSandbox(sandbox: SandboxSession, handoff: BashJobHandoff, options?: {
    readonly keepOutputDirectory?: boolean;
}): Promise<void>;
export declare function timeoutBashJobOnSandbox(sandbox: SandboxSession, handoff: BashJobHandoff, message: string): Promise<BashCompletedResult>;
export {};
