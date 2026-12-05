import type { ToolArtifact } from "./tool-artifacts.js";
/** Creates a single-host development store. Use a private directory on a local filesystem. */
export declare function localToolArtifactStore(directory: string): {
    put(scope: string, { descriptor, bytes }: import("./tool-artifacts.js").ToolArtifactObject, expiresAt: number, quota: Readonly<import("./tool-artifacts.js").ToolArtifactQuota>): Promise<void>;
    read(scope: string, handle: string): Promise<{
        descriptor: ToolArtifact;
        bytes: Uint8Array<ArrayBufferLike>;
    } | undefined>;
    releaseMedia(scope: string, handles: readonly string[], signal: AbortSignal): Promise<void>;
    lease(scope: string, expiresAt: number, operation: "close" | "extend", signal?: AbortSignal): Promise<void>;
} & {
    close(): void;
};
