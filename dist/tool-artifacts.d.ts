import type { Context } from "@temporalio/activity";
import type { ToolArtifact } from "./tool-media-ref.js";
export type { ToolArtifact } from "./tool-media-ref.js";
export { ArtifactBlobPreconditionError, blobToolArtifactStore, type ArtifactBlobDriver, type ArtifactBlobObject, type BlobToolArtifactStoreOptions, } from "./blob-tool-artifacts.js";
export { postgresToolArtifactStore, type ArtifactBlobBackend, type PostgresPoolLike, type PostgresQueryClient, type PostgresQueryResult, type PostgresToolArtifactStoreOptions, type PostgresTransactionClient, } from "./postgres-tool-artifacts.js";
export { sandboxToolArtifactStore, type ResolvedArtifactSandbox, type SandboxToolArtifactStoreOptions, } from "./sandbox-tool-artifacts.js";
export { verifyToolArtifactStore, type VerifyToolArtifactStoreOptions } from "./tool-artifacts-conformance.js";
export declare const ARTIFACT_RETENTION_MS: number;
export interface ToolArtifactQuota {
    maxObjects: number;
    maxBytes: number;
}
export interface ToolArtifactObject {
    descriptor: ToolArtifact;
    bytes: Uint8Array;
}
/**
 * Private storage, shared by all workers of a project. Put must commit the immutable
 * object, quota reservation and lease atomically. Apply the supplied quota per scope
 * and object kind. An identical write is idempotent and consumes no additional quota.
 * Read must enforce expiry. Backends must sweep expired scopes, including terminated sessions.
 * Closing a scope caps its expiry and prevents subsequent extensions or writes.
 * Released media stops counting toward quota and keeps its last expiry.
 * A later put for a released handle reserves quota again.
 */
export interface ToolArtifactStore {
    put(scope: string, object: ToolArtifactObject, expiresAt: number, quota: Readonly<ToolArtifactQuota>): Promise<void>;
    read(scope: string, handle: string): Promise<ToolArtifactObject | undefined>;
    releaseMedia(scope: string, handles: readonly string[], signal: AbortSignal): Promise<void>;
    lease(scope: string, expiresAt: number, operation: "extend" | "close", signal: AbortSignal): Promise<void>;
}
export interface ToolArtifactStorage {
    store: ToolArtifactStore;
    /** Stable project identifier shared by the worker and the host that serves artifact bytes. */
    project: string;
}
export declare const artifactScope: (project: string, namespace: string, workflowId: string, firstRunId: string) => string;
export declare function storeToolArtifact(store: ToolArtifactStore, scope: string, bytes: Uint8Array, metadata: Pick<ToolArtifact, "kind" | "mediaType" | "filename">, expiresAt: number): Promise<ToolArtifact>;
/** Call after the project's normal session access check. The authorized execution chain must come from the host. */
export declare function resolveToolArtifact(storage: ToolArtifactStorage, session: {
    namespace: string;
    workflowId: string;
    firstRunId: string;
}, handle: string): Promise<ToolArtifactObject | undefined>;
export declare function readToolArtifact(store: ToolArtifactStore, scope: string, handle: string): Promise<ToolArtifactObject | undefined>;
export declare function toolArtifactTarget(storage: ToolArtifactStorage | undefined, context: Context, idleMs: number, retentionMs?: number): Promise<{
    store: ToolArtifactStore;
    scope: string;
    expiresAt: number;
} | undefined>;
export declare function updateToolArtifactLease(target: NonNullable<Awaited<ReturnType<typeof toolArtifactTarget>>>, operation: "extend" | "close"): Promise<void>;
export declare function releaseToolArtifactMedia(target: NonNullable<Awaited<ReturnType<typeof toolArtifactTarget>>>, handles: readonly string[]): Promise<void>;
