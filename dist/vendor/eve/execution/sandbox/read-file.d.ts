import { type MediaMetadata } from "../../internal/attachments/media-metadata.js";
import type { SandboxSession } from "../../shared/sandbox-session.js";
export interface ReadFileInput {
    readonly filePath: string;
    readonly limit?: number;
    readonly offset?: number;
}
export interface ReadFileResult {
    readonly content: string;
    readonly file?: MediaMetadata;
    readonly nextOffset?: number;
    readonly path: string;
    readonly totalLines: number;
    readonly truncated: boolean;
}
export declare function executeReadFileOnSandbox(sandbox: SandboxSession, args: ReadFileInput): Promise<ReadFileResult>;
