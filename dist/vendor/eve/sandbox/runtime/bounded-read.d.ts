import type { SandboxSession } from "../../shared/sandbox-session.js";
export interface BoundedRead {
    readonly bytes: Buffer;
    readonly overflowed: boolean;
}
export declare function readSandboxFileBounded(sandbox: Pick<SandboxSession, "readFile">, path: string, maxBytes: number): Promise<BoundedRead | null>;
