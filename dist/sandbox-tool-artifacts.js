import { createHash } from "node:crypto";
import { Context } from "@temporalio/activity";
import { CHILD_BINDING_QUERY } from "./execution/tasks/types.js";
import { contextStorage, SandboxKey } from "./sandbox/shims/context.js";
import { isDelegatedWorkflowId, SANDBOX_STATE_QUERY } from "./types.js";
import { shellQuote } from "./vendor/eve/shared/shell-quote.js";
const DEFAULT_DIRECTORY = "/tmp/.teve/artifacts";
const DEFAULT_CACHE_BYTES = 64 * 1024 * 1024;
const SANDBOX_STORE_BINDER = Symbol.for("teve.sandbox-artifact-store-binder");
function workflowIdFromScope(scope) {
    try {
        const parsed = JSON.parse(scope);
        return Array.isArray(parsed) && typeof parsed[2] === "string" ? parsed[2] : undefined;
    }
    catch {
        return undefined;
    }
}
function rootAgentFromWorkflowId(workflowId) {
    if (!workflowId.startsWith("teve:") || isDelegatedWorkflowId(workflowId))
        return undefined;
    const rest = workflowId.slice("teve:".length);
    const sep = rest.indexOf(":");
    return sep > 0 ? rest.slice(0, sep) : undefined;
}
function parseLease(text) {
    if (text === null)
        return undefined;
    try {
        const parsed = JSON.parse(text);
        if (typeof parsed.expiresAt !== "number" || typeof parsed.closed !== "boolean")
            return undefined;
        return { expiresAt: parsed.expiresAt, closed: parsed.closed };
    }
    catch {
        return undefined;
    }
}
function parseDescriptor(text) {
    if (text === null)
        return undefined;
    try {
        const parsed = JSON.parse(text);
        if (typeof parsed.handle !== "string" || typeof parsed.kind !== "string" ||
            typeof parsed.mediaType !== "string" || typeof parsed.size !== "number") {
            return undefined;
        }
        return parsed;
    }
    catch {
        return undefined;
    }
}
function parseReleaseExpiry(text) {
    if (text === null)
        return undefined;
    const value = Number(text.trim());
    return Number.isFinite(value) ? value : undefined;
}
async function resolveFromRegistry(registry, scope, signal) {
    signal?.throwIfAborted();
    let context;
    try {
        context = Context.current();
    }
    catch {
        return undefined;
    }
    const workflowId = workflowIdFromScope(scope);
    if (workflowId === undefined)
        return undefined;
    const handle = context.client.workflow.getHandle(workflowId);
    const runQuery = (query) => signal === undefined ? query() : context.client.withAbortSignal(signal, query);
    const state = await runQuery(() => handle.query(SANDBOX_STATE_QUERY)).catch(() => null);
    if (state === null)
        return undefined;
    const agentName = rootAgentFromWorkflowId(workflowId);
    if (agentName !== undefined) {
        const loaded = registry.get(agentName);
        const agentSandbox = loaded.sandbox ?? (state.providerName === "default" ? loaded.dynamicToolSandbox?.() : undefined);
        if (agentSandbox === undefined)
            return undefined;
        const opened = await agentSandbox.open(state.sessionId, state);
        return { sandbox: opened.sandbox, close: () => opened.close() };
    }
    if (!isDelegatedWorkflowId(workflowId))
        return undefined;
    const binding = await runQuery(() => handle.query(CHILD_BINDING_QUERY)).catch(() => undefined);
    const parentName = binding === undefined ? undefined : rootAgentFromWorkflowId(binding.parent.sessionId);
    if (parentName === undefined)
        return undefined;
    const parent = registry.get(parentName);
    const child = [...(parent.children?.values() ?? [])].find((candidate) => {
        const candidateSandbox = candidate.sandbox ?? (state.providerName === "default" ? candidate.dynamicToolSandbox?.() : undefined);
        return candidateSandbox?.providerName === state.providerName;
    });
    const childSandbox = child?.sandbox ?? (state.providerName === "default" ? child?.dynamicToolSandbox?.() : undefined);
    if (childSandbox === undefined)
        return undefined;
    const opened = await childSandbox.open(state.sessionId, state);
    return { sandbox: opened.sandbox, close: () => opened.close() };
}
function createSandboxStore(options, registry) {
    const rootDir = (options.directory ?? DEFAULT_DIRECTORY).replace(/\/+$/, "") || DEFAULT_DIRECTORY;
    const cacheLimit = options.cacheBytes ?? DEFAULT_CACHE_BYTES;
    const cache = new Map();
    let cachedBytes = 0;
    const queues = new Map();
    const scopeDirOf = (scope) => `${rootDir}/${createHash("sha256").update(scope).digest("hex").slice(0, 32)}`;
    const leasePathOf = (dir) => `${dir}/lease.json`;
    const descriptorPathOf = (dir, handle) => `${dir}/${handle}.json`;
    const dataPathOf = (dir, handle) => `${dir}/${handle}.bin`;
    const releasedPathOf = (dir, handle) => `${dir}/${handle}.released`;
    const cacheKeyOf = (scope, handle) => `${scope}\0${handle}`;
    const cacheDelete = (key) => {
        const entry = cache.get(key);
        if (entry === undefined)
            return;
        cache.delete(key);
        cachedBytes -= entry.bytes.byteLength;
    };
    const cacheEvictScope = (scope) => {
        for (const [key, entry] of cache) {
            if (entry.scope === scope)
                cacheDelete(key);
        }
    };
    const cacheSet = (scope, descriptor, bytes, expiresAt) => {
        if (cacheLimit <= 0 || bytes.byteLength > cacheLimit)
            return;
        const key = cacheKeyOf(scope, descriptor.handle);
        cacheDelete(key);
        cache.set(key, { scope, descriptor, bytes: new Uint8Array(bytes), expiresAt });
        cachedBytes += bytes.byteLength;
        for (const oldest of cache.keys()) {
            if (cachedBytes <= cacheLimit)
                break;
            cacheDelete(oldest);
        }
    };
    const cacheGet = (scope, handle, now) => {
        const key = cacheKeyOf(scope, handle);
        const entry = cache.get(key);
        if (entry === undefined)
            return undefined;
        if (entry.expiresAt <= now) {
            cacheDelete(key);
            return undefined;
        }
        cache.delete(key);
        cache.set(key, entry);
        return { descriptor: entry.descriptor, bytes: entry.bytes };
    };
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
    const withSandbox = async (scope, signal, run) => {
        signal?.throwIfAborted();
        if (options.resolveSandbox !== undefined) {
            const resolved = await options.resolveSandbox(scope, signal);
            if (resolved === undefined)
                return undefined;
            try {
                return await run(resolved.sandbox);
            }
            finally {
                await resolved.close?.().catch(() => undefined);
            }
        }
        const active = await contextStorage.getStore()?.get(SandboxKey)?.get().catch(() => undefined);
        if (active !== undefined && active !== null) {
            return await run(active);
        }
        if (registry === undefined)
            return undefined;
        const resolved = await resolveFromRegistry(registry, scope, signal);
        if (resolved === undefined)
            return undefined;
        try {
            return await run(resolved.sandbox);
        }
        finally {
            await resolved.close?.().catch(() => undefined);
        }
    };
    const readActiveDescriptors = async (sandbox, dir, now, signal) => {
        const quoted = shellQuote(dir);
        const result = await sandbox.run({
            signal,
            command: [
                `dir=${quoted}`,
                `[ -d "$dir" ] || exit 0`,
                `for f in "$dir"/*.json; do`,
                `  [ -f "$f" ] || continue`,
                `  b="\${f##*/}"`,
                `  [ "$b" = "lease.json" ] && continue`,
                `  h="\${b%.json}"`,
                `  if [ -f "$dir/$h.released" ]; then`,
                `    exp="$(cat "$dir/$h.released" 2>/dev/null || true)"`,
                `    if [ -n "$exp" ] && [ "$exp" -le ${now} ] 2>/dev/null; then`,
                `      rm -f "$dir/$h.json" "$dir/$h.bin" "$dir/$h.released"`,
                `    fi`,
                `    continue`,
                `  fi`,
                `  cat "$f"`,
                `  printf '\\n'`,
                `done`,
            ].join("\n"),
        });
        if (result.exitCode !== 0)
            return [];
        const active = [];
        for (const line of result.stdout.split("\n")) {
            const trimmed = line.trim();
            if (trimmed === "")
                continue;
            const parsed = parseDescriptor(trimmed);
            if (parsed !== undefined)
                active.push(parsed);
        }
        return active;
    };
    const store = {
        async put(scope, { descriptor, bytes }, expiresAt, quota) {
            await serialized(scope, async () => {
                const stored = await withSandbox(scope, undefined, async (sandbox) => {
                    const dir = scopeDirOf(scope);
                    const now = Date.now();
                    let lease = parseLease(await sandbox.readTextFile({ path: leasePathOf(dir) }));
                    if (lease !== undefined && lease.expiresAt <= now) {
                        await sandbox.removePath({ path: dir, recursive: true, force: true });
                        cacheEvictScope(scope);
                        lease = undefined;
                    }
                    if (lease?.closed === true) {
                        throw new Error("The session's artifact lease is closed.");
                    }
                    const nextExpires = lease === undefined ? expiresAt : Math.max(lease.expiresAt, expiresAt);
                    const existingDescriptor = parseDescriptor(await sandbox.readTextFile({ path: descriptorPathOf(dir, descriptor.handle) }));
                    const releasedMarker = parseReleaseExpiry(await sandbox.readTextFile({ path: releasedPathOf(dir, descriptor.handle) }));
                    if (existingDescriptor !== undefined && releasedMarker === undefined) {
                        if (lease === undefined || nextExpires !== lease.expiresAt) {
                            await sandbox.writeTextFile({ path: leasePathOf(dir), content: JSON.stringify({ expiresAt: nextExpires, closed: false }) });
                        }
                        cacheSet(scope, descriptor, bytes, nextExpires);
                        return true;
                    }
                    const active = await readActiveDescriptors(sandbox, dir, now);
                    let count = 0;
                    let size = 0;
                    for (const item of active) {
                        if (item.kind !== descriptor.kind)
                            continue;
                        count += 1;
                        size += item.size;
                    }
                    if (count >= quota.maxObjects || size + bytes.byteLength > quota.maxBytes) {
                        throw new Error("The session reached its artifact quota.");
                    }
                    await sandbox.writeBinaryFile({ path: dataPathOf(dir, descriptor.handle), content: bytes });
                    await sandbox.writeTextFile({ path: descriptorPathOf(dir, descriptor.handle), content: JSON.stringify(descriptor) });
                    if (releasedMarker !== undefined) {
                        await sandbox.removePath({ path: releasedPathOf(dir, descriptor.handle), force: true });
                    }
                    await sandbox.writeTextFile({
                        path: leasePathOf(dir),
                        content: JSON.stringify({ expiresAt: nextExpires, closed: false }),
                    });
                    cacheSet(scope, descriptor, bytes, nextExpires);
                    return true;
                });
                if (stored !== true) {
                    throw new Error("sandboxToolArtifactStore requires a session with an active sandbox. Configure a shared ToolArtifactStore for agents without a sandbox.");
                }
            });
        },
        async read(scope, handle) {
            const now = Date.now();
            const hit = cacheGet(scope, handle, now);
            if (hit !== undefined)
                return hit;
            return await withSandbox(scope, undefined, async (sandbox) => {
                const dir = scopeDirOf(scope);
                const lease = parseLease(await sandbox.readTextFile({ path: leasePathOf(dir) }));
                if (lease === undefined || lease.expiresAt <= now)
                    return undefined;
                const releasedExpiry = parseReleaseExpiry(await sandbox.readTextFile({ path: releasedPathOf(dir, handle) }));
                if (releasedExpiry !== undefined && releasedExpiry <= now)
                    return undefined;
                const descriptor = parseDescriptor(await sandbox.readTextFile({ path: descriptorPathOf(dir, handle) }));
                if (descriptor === undefined)
                    return undefined;
                const bytes = await sandbox.readBinaryFile({ path: dataPathOf(dir, handle) });
                if (bytes === null)
                    return undefined;
                const plain = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
                const effectiveExpiry = releasedExpiry === undefined ? lease.expiresAt : Math.min(lease.expiresAt, releasedExpiry);
                cacheSet(scope, descriptor, plain, effectiveExpiry);
                return { descriptor, bytes: plain };
            });
        },
        async releaseMedia(scope, handles, signal) {
            signal.throwIfAborted();
            if (handles.length === 0)
                return;
            await serialized(scope, async () => {
                cacheEvictScope(scope);
                await withSandbox(scope, signal, async (sandbox) => {
                    const dir = scopeDirOf(scope);
                    const now = Date.now();
                    const lease = parseLease(await sandbox.readTextFile({ path: leasePathOf(dir), signal }));
                    if (lease === undefined || lease.expiresAt <= now)
                        return;
                    for (const handle of handles) {
                        signal.throwIfAborted();
                        const descriptor = parseDescriptor(await sandbox.readTextFile({ path: descriptorPathOf(dir, handle), signal }));
                        if (descriptor === undefined || descriptor.kind !== "media")
                            continue;
                        const existingRelease = await sandbox.readTextFile({ path: releasedPathOf(dir, handle), signal });
                        if (existingRelease !== null)
                            continue;
                        await sandbox.writeTextFile({
                            path: releasedPathOf(dir, handle),
                            content: String(lease.expiresAt),
                            signal,
                        });
                    }
                });
            });
        },
        async lease(scope, expiresAt, operation, signal) {
            signal.throwIfAborted();
            await serialized(scope, async () => {
                if (operation === "close")
                    cacheEvictScope(scope);
                await withSandbox(scope, signal, async (sandbox) => {
                    const dir = scopeDirOf(scope);
                    const now = Date.now();
                    let lease = parseLease(await sandbox.readTextFile({ path: leasePathOf(dir), signal }));
                    if (lease !== undefined && lease.expiresAt <= now) {
                        await sandbox.removePath({ path: dir, recursive: true, force: true, signal });
                        cacheEvictScope(scope);
                        lease = undefined;
                    }
                    if (operation === "extend") {
                        if (lease === undefined || lease.closed)
                            return;
                        const nextExpires = Math.max(lease.expiresAt, expiresAt);
                        if (nextExpires !== lease.expiresAt) {
                            await sandbox.writeTextFile({
                                path: leasePathOf(dir),
                                content: JSON.stringify({ expiresAt: nextExpires, closed: false }),
                                signal,
                            });
                        }
                        return;
                    }
                    const nextExpires = lease === undefined ? expiresAt : Math.min(lease.expiresAt, expiresAt);
                    if (nextExpires <= now) {
                        await sandbox.removePath({ path: dir, recursive: true, force: true, signal });
                        return;
                    }
                    await sandbox.writeTextFile({
                        path: leasePathOf(dir),
                        content: JSON.stringify({ expiresAt: nextExpires, closed: true }),
                        signal,
                    });
                });
            });
        },
    };
    return Object.assign(store, {
        [SANDBOX_STORE_BINDER]: ((nextRegistry) => createSandboxStore(options, nextRegistry)),
    });
}
export function sandboxToolArtifactStore(options = {}) {
    return createSandboxStore(options);
}
export function bindToolArtifactStorage(storage, registry) {
    if (storage === undefined)
        return undefined;
    const binder = Reflect.get(storage.store, SANDBOX_STORE_BINDER);
    return typeof binder === "function" ? { ...storage, store: binder(registry) } : storage;
}
