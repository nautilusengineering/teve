import type { SandboxSession } from "../../shared/sandbox-session.js";
export interface GlobInput {
    readonly limit?: number;
    readonly path?: string;
    readonly pattern: string;
}
export interface GlobResult {
    readonly content: string;
    readonly count: number;
    readonly path: string;
    readonly truncated: boolean;
}
export declare function executeGlobOnSandbox(sandbox: SandboxSession, args: GlobInput): Promise<GlobResult>;
