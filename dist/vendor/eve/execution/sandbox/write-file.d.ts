import type { SandboxSession } from "../../shared/sandbox-session.js";
export interface WriteFileInput {
    readonly content: string;
    readonly filePath: string;
}
export interface WriteFileResult {
    readonly existed: boolean;
    readonly path: string;
}
export declare function refreshReadFileStamp(filePath: string, before: string, after: string): void;
export declare function executeWriteFileOnSandbox(sandbox: SandboxSession, args: WriteFileInput): Promise<WriteFileResult>;
