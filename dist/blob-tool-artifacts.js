import { createHash } from "node:crypto";
export class ArtifactBlobPreconditionError extends Error {
    constructor(message = "Artifact blob precondition failed.") {
        super(message);
        this.name = "ArtifactBlobPreconditionError";
    }
}
const PRECONDITION_NAMES = new Set([
    "ArtifactBlobPreconditionError",
    "BlobPreconditionFailedError",
    "PreconditionFailed",
    "ConditionalRequestConflict",
]);
function isPreconditionError(error) {
    if (error instanceof ArtifactBlobPreconditionError)
        return true;
    if (typeof error !== "object" || error === null)
        return false;
    const candidate = error;
    if (typeof candidate.name === "string" && PRECONDITION_NAMES.has(candidate.name))
        return true;
    return candidate.statusCode === 412 || candidate.status === 412 || candidate.$metadata?.httpStatusCode === 412;
}
function normalizePrefix(value) {
    const cleaned = value.replace(/^\/+|\/+$/g, "");
    if (cleaned === "")
        throw new Error("Blob artifact store prefix cannot be empty.");
    return cleaned;
}
function sleep(ms, signal) {
    if (signal?.aborted)
        return Promise.reject(signal.reason);
    return new Promise((resolve, reject) => {
        const onAbort = () => {
            clearTimeout(timer);
            reject(signal?.reason);
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}
function decodeLease(bytes) {
    try {
        const parsed = JSON.parse(Buffer.from(bytes).toString("utf8"));
        if (typeof parsed.expiresAt !== "number" || typeof parsed.closed !== "boolean" ||
            typeof parsed.artifacts !== "object" || parsed.artifacts === null) {
            return undefined;
        }
        return { expiresAt: parsed.expiresAt, closed: parsed.closed, artifacts: { ...parsed.artifacts } };
    }
    catch {
        return undefined;
    }
}
export function blobToolArtifactStore(driver, options = {}) {
    const prefix = normalizePrefix(options.prefix ?? "teve-artifacts");
    const maxRetries = options.maxRetries ?? 16;
    const sweepIntervalMs = options.sweepIntervalMs ?? 0;
    const queues = new Map();
    const scopePrefixOf = (scope) => `${prefix}/${createHash("sha256").update(scope).digest("hex").slice(0, 32)}`;
    const leaseKeyOf = (scopePrefix) => `${scopePrefix}/lease.json`;
    const objectKeyOf = (scopePrefix, handle) => `${scopePrefix}/objects/${handle}`;
    const serialized = async (scope, run) => {
        const previous = queues.get(scope) ?? Promise.resolve();
        let release;
        const current = new Promise((resolve) => {
            release = resolve;
        });
        const queued = previous.then(() => current);
        queues.set(scope, queued);
        await previous;
        try {
            return await run();
        }
        finally {
            release();
            if (queues.get(scope) === queued)
                queues.delete(scope);
        }
    };
    const sweepRecord = (scopePrefix, record, now) => {
        if (record === undefined)
            return { record: undefined, expiredKeys: [], changed: false };
        if (record.expiresAt <= now) {
            const expiredKeys = Object.keys(record.artifacts).map((handle) => objectKeyOf(scopePrefix, handle));
            return { record: undefined, expiredKeys, changed: true };
        }
        const expiredKeys = [];
        const artifacts = {};
        let changed = false;
        for (const [handle, entry] of Object.entries(record.artifacts)) {
            if (entry.releasedExpiresAt !== undefined && entry.releasedExpiresAt <= now) {
                expiredKeys.push(objectKeyOf(scopePrefix, handle));
                changed = true;
            }
            else {
                artifacts[handle] = entry;
            }
        }
        return { record: changed ? { ...record, artifacts } : record, expiredKeys, changed };
    };
    const mutateLease = async (scope, mutate, signal) => {
        const scopePrefix = scopePrefixOf(scope);
        const leaseKey = leaseKeyOf(scopePrefix);
        return await serialized(scope, async () => {
            for (let attempt = 0;; attempt += 1) {
                signal?.throwIfAborted();
                const existing = await driver.get(leaseKey, signal);
                const now = Date.now();
                const decoded = existing === undefined ? undefined : decodeLease(existing.bytes);
                const swept = sweepRecord(scopePrefix, decoded, now);
                const outcome = mutate(swept.record, now);
                const deletedKeys = [...swept.expiredKeys, ...(outcome.deletedKeys ?? [])];
                try {
                    if (outcome.next !== null) {
                        const payload = Buffer.from(JSON.stringify(outcome.next), "utf8");
                        await driver.put(leaseKey, payload, {
                            contentType: "application/json",
                            ...(existing === undefined ? { ifNoneMatch: "*" } : existing.etag !== undefined ? { ifMatch: existing.etag } : {}),
                            signal,
                        });
                    }
                    else if (swept.changed && swept.record === undefined && existing !== undefined) {
                        deletedKeys.push(leaseKey);
                    }
                    if (deletedKeys.length > 0) {
                        await driver.delete([...new Set(deletedKeys)], signal).catch(() => undefined);
                    }
                    return outcome.result;
                }
                catch (error) {
                    if (!isPreconditionError(error) || attempt >= maxRetries)
                        throw error;
                    await sleep(Math.min(200, 5 * 2 ** Math.min(attempt, 5)) + Math.floor(Math.random() * 15), signal);
                }
            }
        });
    };
    const sweep = async (signal) => {
        if (driver.list === undefined)
            return;
        const keys = await driver.list(`${prefix}/`, signal);
        const now = Date.now();
        for (const key of keys) {
            signal?.throwIfAborted();
            if (!key.endsWith("/lease.json"))
                continue;
            const scopePrefix = key.slice(0, -"/lease.json".length);
            const existing = await driver.get(key, signal);
            if (existing === undefined)
                continue;
            const decoded = decodeLease(existing.bytes);
            const swept = sweepRecord(scopePrefix, decoded, now);
            if (!swept.changed)
                continue;
            if (swept.record === undefined) {
                await driver.delete([...swept.expiredKeys, key], signal).catch(() => undefined);
            }
            else {
                try {
                    await driver.put(key, Buffer.from(JSON.stringify(swept.record), "utf8"), {
                        contentType: "application/json",
                        ...(existing.etag !== undefined ? { ifMatch: existing.etag } : {}),
                        signal,
                    });
                    if (swept.expiredKeys.length > 0) {
                        await driver.delete(swept.expiredKeys, signal).catch(() => undefined);
                    }
                }
                catch (error) {
                    if (!isPreconditionError(error))
                        throw error;
                }
            }
        }
    };
    const store = {
        async put(scope, { descriptor, bytes }, expiresAt, quota) {
            const scopePrefix = scopePrefixOf(scope);
            const objectKey = objectKeyOf(scopePrefix, descriptor.handle);
            await driver.put(objectKey, bytes, { contentType: descriptor.mediaType });
            let existedBefore = false;
            try {
                await mutateLease(scope, (record) => {
                    existedBefore = record !== undefined && Object.hasOwn(record.artifacts, descriptor.handle);
                    if (record?.closed === true) {
                        throw new Error("The session's artifact lease is closed.");
                    }
                    const base = record ?? { expiresAt, closed: false, artifacts: {} };
                    const nextExpires = Math.max(base.expiresAt, expiresAt);
                    const existing = base.artifacts[descriptor.handle];
                    if (existing !== undefined && existing.releasedExpiresAt === undefined) {
                        return {
                            next: nextExpires === base.expiresAt ? null : { ...base, expiresAt: nextExpires },
                            result: undefined,
                        };
                    }
                    let count = 0;
                    let size = 0;
                    for (const entry of Object.values(base.artifacts)) {
                        if (entry.releasedExpiresAt !== undefined || entry.descriptor.kind !== descriptor.kind)
                            continue;
                        count += 1;
                        size += entry.descriptor.size;
                    }
                    if (count >= quota.maxObjects || size + bytes.byteLength > quota.maxBytes) {
                        throw new Error("The session reached its artifact quota.");
                    }
                    return {
                        next: {
                            expiresAt: nextExpires,
                            closed: false,
                            artifacts: { ...base.artifacts, [descriptor.handle]: { descriptor } },
                        },
                        result: undefined,
                    };
                });
            }
            catch (error) {
                if (!existedBefore)
                    await driver.delete([objectKey]).catch(() => undefined);
                throw error;
            }
        },
        async read(scope, handle) {
            const scopePrefix = scopePrefixOf(scope);
            const lease = await driver.get(leaseKeyOf(scopePrefix));
            if (lease === undefined)
                return undefined;
            const record = decodeLease(lease.bytes);
            const now = Date.now();
            if (record === undefined || record.expiresAt <= now)
                return undefined;
            const entry = record.artifacts[handle];
            if (entry === undefined)
                return undefined;
            if (entry.releasedExpiresAt !== undefined && entry.releasedExpiresAt <= now)
                return undefined;
            const object = await driver.get(objectKeyOf(scopePrefix, handle));
            if (object === undefined)
                return undefined;
            return { descriptor: entry.descriptor, bytes: object.bytes };
        },
        async releaseMedia(scope, handles, signal) {
            signal.throwIfAborted();
            if (handles.length === 0)
                return;
            const set = new Set(handles);
            await mutateLease(scope, (record) => {
                if (record === undefined)
                    return { next: null, result: undefined };
                let changed = false;
                const artifacts = { ...record.artifacts };
                for (const handle of set) {
                    const entry = artifacts[handle];
                    if (entry !== undefined && entry.descriptor.kind === "media" && entry.releasedExpiresAt === undefined) {
                        artifacts[handle] = { ...entry, releasedExpiresAt: record.expiresAt };
                        changed = true;
                    }
                }
                return { next: changed ? { ...record, artifacts } : null, result: undefined };
            }, signal);
        },
        async lease(scope, expiresAt, operation, signal) {
            signal.throwIfAborted();
            await mutateLease(scope, (record) => {
                if (operation === "extend") {
                    if (record === undefined || record.closed)
                        return { next: null, result: undefined };
                    const nextExpires = Math.max(record.expiresAt, expiresAt);
                    return { next: nextExpires === record.expiresAt ? null : { ...record, expiresAt: nextExpires }, result: undefined };
                }
                const nextExpires = record === undefined ? expiresAt : Math.min(record.expiresAt, expiresAt);
                return {
                    next: {
                        expiresAt: nextExpires,
                        closed: true,
                        artifacts: record?.artifacts ?? {},
                    },
                    result: undefined,
                };
            }, signal);
        },
    };
    const timer = sweepIntervalMs > 0
        ? setInterval(() => {
            void sweep().catch(() => undefined);
        }, sweepIntervalMs).unref()
        : undefined;
    return Object.assign(store, {
        sweep,
        close() {
            if (timer !== undefined)
                clearInterval(timer);
        },
    });
}
