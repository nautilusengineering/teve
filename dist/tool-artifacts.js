import { createHash } from "node:crypto";
export { ArtifactBlobPreconditionError, blobToolArtifactStore, } from "./blob-tool-artifacts.js";
export { postgresToolArtifactStore, } from "./postgres-tool-artifacts.js";
export { sandboxToolArtifactStore, } from "./sandbox-tool-artifacts.js";
export { verifyToolArtifactStore } from "./tool-artifacts-conformance.js";
export const ARTIFACT_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;
// Media has no object limit, as in eve; compaction and clear free it.
const QUOTAS = {
    media: Object.freeze({ maxObjects: Number.POSITIVE_INFINITY, maxBytes: 24 * 1024 * 1024 }),
    result: Object.freeze({ maxObjects: 16, maxBytes: 8 * 1024 * 1024 }),
};
export const artifactScope = (project, namespace, workflowId, firstRunId) => JSON.stringify([project, namespace, workflowId, firstRunId]);
function handleOf(scope, descriptor, bytes) {
    return createHash("sha256")
        .update(JSON.stringify([scope, descriptor.kind, descriptor.mediaType, descriptor.filename ?? null]))
        .update(bytes)
        .digest("hex");
}
export async function storeToolArtifact(store, scope, bytes, metadata, expiresAt) {
    const details = { ...metadata, size: bytes.byteLength };
    const descriptor = { ...details, handle: handleOf(scope, details, bytes) };
    await store.put(scope, { descriptor, bytes }, expiresAt, QUOTAS[metadata.kind]);
    return descriptor;
}
/** Call after the project's normal session access check. The authorized execution chain must come from the host. */
export async function resolveToolArtifact(storage, session, handle) {
    return await readToolArtifact(storage.store, artifactScope(storage.project, session.namespace, session.workflowId, session.firstRunId), handle);
}
export async function readToolArtifact(store, scope, handle) {
    if (!/^[a-f0-9]{64}$/.test(handle))
        return undefined;
    const found = await store.read(scope, handle);
    if (found === undefined || found.descriptor.handle !== handle || found.descriptor.size !== found.bytes.byteLength ||
        handleOf(scope, found.descriptor, found.bytes) !== handle)
        return undefined;
    return found;
}
const ARTIFACT_OPERATION_TIMEOUT_MS = 2_000;
export async function toolArtifactTarget(storage, context, idleMs, retentionMs = ARTIFACT_RETENTION_MS) {
    const { workflowExecution, workflowNamespace, namespace } = context.info;
    if (!storage || !workflowExecution)
        return undefined;
    const { workflowId, runId } = workflowExecution;
    try {
        const client = context.client.workflow;
        const { raw } = await client.withDeadline(Date.now() + ARTIFACT_OPERATION_TIMEOUT_MS, () => client.getHandle(workflowId, runId).describe());
        const firstRunId = raw.workflowExecutionInfo?.firstRunId;
        if (!firstRunId)
            throw new Error("Temporal did not return the first execution run ID.");
        return {
            store: storage.store,
            scope: artifactScope(storage.project, workflowNamespace ?? namespace, workflowId, firstRunId),
            expiresAt: Date.now() + retentionMs + idleMs,
        };
    }
    catch {
        context.log.warn("teve could not resolve the tool artifact execution chain", { workflowId, runId });
        return undefined;
    }
}
export async function updateToolArtifactLease(target, operation) {
    await artifactOperation((signal) => target.store.lease(target.scope, target.expiresAt, operation, signal));
}
export async function releaseToolArtifactMedia(target, handles) {
    await artifactOperation((signal) => target.store.releaseMedia(target.scope, handles, signal));
}
async function artifactOperation(run) {
    const controller = new AbortController();
    let timeout;
    try {
        const deadline = new Promise((_resolve, reject) => {
            timeout = setTimeout(() => {
                const error = new Error("The tool artifact lease operation timed out.");
                controller.abort(error);
                reject(error);
            }, ARTIFACT_OPERATION_TIMEOUT_MS);
        });
        await Promise.race([run(controller.signal), deadline]);
    }
    finally {
        clearTimeout(timeout);
    }
}
