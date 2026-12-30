import type { SandboxSession } from "../shared/sandbox-session.js";
export declare const MAX_SAVED_BYTES: number;
export interface SavedFile {
    readonly bytes: number;
    readonly modified: number;
    readonly path: string;
}
export interface SandboxFileStore {
    list(sandbox: SandboxSession): Promise<SavedFile[]>;
    save(sandbox: SandboxSession, file: {
        readonly path: string;
        readonly text: string;
    }): Promise<readonly string[]>;
}
export declare function sandboxFileStore(options: {
    readonly directory: string;
    readonly label: string;
}): SandboxFileStore;
