import { createHash } from "node:crypto";
import type { Context } from "@temporalio/activity";
import type { ToolArtifact } from "./tool-media-ref.js";

export type { ToolArtifact } from "./tool-media-ref.js";
export {
  ArtifactBlobPreconditionError,
  blobToolArtifactStore,
  type ArtifactBlobDriver,
  type ArtifactBlobObject,
  type BlobToolArtifactStoreOptions,
} from "./blob-tool-artifacts.js";
export {
  postgresToolArtifactStore,
  type ArtifactBlobBackend,
  type PostgresPoolLike,
  type PostgresQueryClient,
  type PostgresQueryResult,
  type PostgresToolArtifactStoreOptions,
  type PostgresTransactionClient,
} from "./postgres-tool-artifacts.js";
export {
  sandboxToolArtifactStore,
  type ResolvedArtifactSandbox,
  type SandboxToolArtifactStoreOptions,
} from "./sandbox-tool-artifacts.js";
export { verifyToolArtifactStore, type VerifyToolArtifactStoreOptions } from "./tool-artifacts-conformance.js";
export const ARTIFACT_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;

export interface ToolArtifactQuota {
  maxObjects: number;
  maxBytes: number;
}

// Media has no object limit, as in eve; compaction and clear free it.
const QUOTAS = {
  media: Object.freeze({ maxObjects: Number.POSITIVE_INFINITY, maxBytes: 24 * 1024 * 1024 }),
  result: Object.freeze({ maxObjects: 16, maxBytes: 8 * 1024 * 1024 }),
} satisfies Record<ToolArtifact["kind"], ToolArtifactQuota>;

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

export const artifactScope = (project: string, namespace: string, workflowId: string, firstRunId: string) =>
  JSON.stringify([project, namespace, workflowId, firstRunId]);

function handleOf(scope: string, descriptor: Omit<ToolArtifact, "handle">, bytes: Uint8Array): string {
  return createHash("sha256")
    .update(JSON.stringify([scope, descriptor.kind, descriptor.mediaType, descriptor.filename ?? null]))
    .update(bytes)
    .digest("hex");
}

export async function storeToolArtifact(
  store: ToolArtifactStore, scope: string, bytes: Uint8Array,
  metadata: Pick<ToolArtifact, "kind" | "mediaType" | "filename">, expiresAt: number,
): Promise<ToolArtifact> {
  const details = { ...metadata, size: bytes.byteLength };
  const descriptor = { ...details, handle: handleOf(scope, details, bytes) };
  await store.put(scope, { descriptor, bytes }, expiresAt, QUOTAS[metadata.kind]);
  return descriptor;
}

/** Call after the project's normal session access check. The authorized execution chain must come from the host. */
export async function resolveToolArtifact(
  storage: ToolArtifactStorage,
  session: { namespace: string; workflowId: string; firstRunId: string },
  handle: string,
): Promise<ToolArtifactObject | undefined> {
  return await readToolArtifact(storage.store, artifactScope(storage.project, session.namespace, session.workflowId, session.firstRunId), handle);
}

export async function readToolArtifact(store: ToolArtifactStore, scope: string, handle: string): Promise<ToolArtifactObject | undefined> {
  if (!/^[a-f0-9]{64}$/.test(handle)) return undefined;
  const found = await store.read(scope, handle);
  if (found === undefined || found.descriptor.handle !== handle || found.descriptor.size !== found.bytes.byteLength ||
    handleOf(scope, found.descriptor, found.bytes) !== handle) return undefined;
  return found;
}

const ARTIFACT_OPERATION_TIMEOUT_MS = 2_000;

export async function toolArtifactTarget(
  storage: ToolArtifactStorage | undefined, context: Context, idleMs: number, retentionMs = ARTIFACT_RETENTION_MS,
) {
  const { workflowExecution, workflowNamespace, namespace } = context.info;
  if (!storage || !workflowExecution) return undefined;
  const { workflowId, runId } = workflowExecution;
  try {
    const client = context.client.workflow;
    const { raw } = await client.withDeadline(Date.now() + ARTIFACT_OPERATION_TIMEOUT_MS, () =>
      client.getHandle(workflowId, runId).describe(),
    );
    const firstRunId = raw.workflowExecutionInfo?.firstRunId;
    if (!firstRunId) throw new Error("Temporal did not return the first execution run ID.");
    return {
      store: storage.store,
      scope: artifactScope(storage.project, workflowNamespace ?? namespace, workflowId, firstRunId),
      expiresAt: Date.now() + retentionMs + idleMs,
    };
  } catch {
    context.log.warn("teve could not resolve the tool artifact execution chain", { workflowId, runId });
    return undefined;
  }
}

export async function updateToolArtifactLease(
  target: NonNullable<Awaited<ReturnType<typeof toolArtifactTarget>>>, operation: "extend" | "close",
): Promise<void> {
  await artifactOperation((signal) => target.store.lease(target.scope, target.expiresAt, operation, signal));
}

export async function releaseToolArtifactMedia(
  target: NonNullable<Awaited<ReturnType<typeof toolArtifactTarget>>>, handles: readonly string[],
): Promise<void> {
  await artifactOperation((signal) => target.store.releaseMedia(target.scope, handles, signal));
}

async function artifactOperation(run: (signal: AbortSignal) => Promise<void>): Promise<void> {
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        const error = new Error("The tool artifact lease operation timed out.");
        controller.abort(error);
        reject(error);
      }, ARTIFACT_OPERATION_TIMEOUT_MS);
    });
    await Promise.race([run(controller.signal), deadline]);
  } finally {
    clearTimeout(timeout);
  }
}
