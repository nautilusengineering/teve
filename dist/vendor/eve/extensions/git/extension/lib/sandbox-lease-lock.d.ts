import type { SandboxSession } from "@nautilusengineering/teve/sandbox";
export declare const LEASE_LOCK_PATH = "/tmp/eve-github-lease.lock";
export declare const LEASE_WAIT_MS = 60000;
export declare class SandboxLeaseTimeoutError extends Error {
    constructor();
}
export declare function acquireSandboxLeaseLock(sandbox: SandboxSession, owner: string, signal?: AbortSignal, waitMs?: number): Promise<void>;
export declare function releaseSandboxLeaseLock(sandbox: SandboxSession, owner: string, cleanup: (() => PromiseLike<void>) | undefined, cleanupPaths?: readonly string[], onCleanupPathsRemoved?: () => void): Promise<void>;
