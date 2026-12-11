import { createHash } from "node:crypto";
import { Context } from "@temporalio/activity";
import type { ChildBinding } from "./execution/tasks/types.js";
import { CHILD_BINDING_QUERY } from "./execution/tasks/types.js";
import type { AgentRegistry } from "./loader.js";
import { contextStorage, SandboxKey } from "./sandbox/shims/context.js";
import type { ToolArtifact, ToolArtifactObject, ToolArtifactQuota, ToolArtifactStorage, ToolArtifactStore } from "./tool-artifacts.js";
import { isDelegatedWorkflowId, SANDBOX_STATE_QUERY, type SessionSandboxState } from "./types.js";
import type { SandboxSession } from "./vendor/eve/shared/sandbox-session.js";
import { shellQuote } from "./vendor/eve/shared/shell-quote.js";

export interface ResolvedArtifactSandbox {
  readonly sandbox: SandboxSession;
  close?(): Promise<void>;
}

export interface SandboxToolArtifactStoreOptions {
  resolveSandbox?: (scope: string, signal?: AbortSignal) => Promise<ResolvedArtifactSandbox | undefined>;
  directory?: string;
  cacheBytes?: number;
}

interface SandboxLeaseRecord {
  expiresAt: number;
  closed: boolean;
}

interface CachedArtifact {
  readonly scope: string;
  readonly descriptor: ToolArtifact;
  readonly bytes: Uint8Array;
  readonly expiresAt: number;
}

const DEFAULT_DIRECTORY = "/tmp/.teve/artifacts";
const DEFAULT_CACHE_BYTES = 64 * 1024 * 1024;
const SANDBOX_STORE_BINDER = Symbol.for("teve.sandbox-artifact-store-binder");

type StoreBinder = (registry: AgentRegistry) => ToolArtifactStore;

function workflowIdFromScope(scope: string): string | undefined {
  try {
    const parsed = JSON.parse(scope) as unknown;
    return Array.isArray(parsed) && typeof parsed[2] === "string" ? parsed[2] : undefined;
  } catch {
    return undefined;
  }
}

function rootAgentFromWorkflowId(workflowId: string): string | undefined {
  if (!workflowId.startsWith("teve:") || isDelegatedWorkflowId(workflowId)) return undefined;
  const rest = workflowId.slice("teve:".length);
  const sep = rest.indexOf(":");
  return sep > 0 ? rest.slice(0, sep) : undefined;
}

function parseLease(text: string | null): SandboxLeaseRecord | undefined {
  if (text === null) return undefined;
  try {
    const parsed = JSON.parse(text) as Partial<SandboxLeaseRecord>;
    if (typeof parsed.expiresAt !== "number" || typeof parsed.closed !== "boolean") return undefined;
    return { expiresAt: parsed.expiresAt, closed: parsed.closed };
  } catch {
    return undefined;
  }
}

function parseDescriptor(text: string | null): ToolArtifact | undefined {
  if (text === null) return undefined;
  try {
    const parsed = JSON.parse(text) as Partial<ToolArtifact>;
    if (typeof parsed.handle !== "string" || typeof parsed.kind !== "string" ||
      typeof parsed.mediaType !== "string" || typeof parsed.size !== "number") {
      return undefined;
    }
    return parsed as ToolArtifact;
  } catch {
    return undefined;
  }
}

function parseReleaseExpiry(text: string | null): number | undefined {
  if (text === null) return undefined;
  const value = Number(text.trim());
  return Number.isFinite(value) ? value : undefined;
}

async function resolveFromRegistry(
  registry: AgentRegistry,
  scope: string,
  signal?: AbortSignal,
): Promise<ResolvedArtifactSandbox | undefined> {
  signal?.throwIfAborted();
  let context: ReturnType<typeof Context.current>;
  try {
    context = Context.current();
  } catch {
    return undefined;
  }
  const workflowId = workflowIdFromScope(scope);
  if (workflowId === undefined) return undefined;
  const handle = context.client.workflow.getHandle(workflowId);
  const runQuery = <T>(query: () => Promise<T>) =>
    signal === undefined ? query() : context.client.withAbortSignal(signal, query);
  const state = await runQuery(() => handle.query<SessionSandboxState | null>(SANDBOX_STATE_QUERY)).catch(() => null);
  if (state === null) return undefined;
  const agentName = rootAgentFromWorkflowId(workflowId);
  if (agentName !== undefined) {
    const loaded = registry.get(agentName);
    const agentSandbox = loaded.sandbox ?? (state.providerName === "default" ? loaded.dynamicToolSandbox?.() : undefined);
    if (agentSandbox === undefined) return undefined;
    const opened = await agentSandbox.open(state.sessionId, state);
    return { sandbox: opened.sandbox, close: () => opened.close() };
  }
  if (!isDelegatedWorkflowId(workflowId)) return undefined;
  const binding = await runQuery(() => handle.query<ChildBinding>(CHILD_BINDING_QUERY)).catch(() => undefined);
  const parentName = binding === undefined ? undefined : rootAgentFromWorkflowId(binding.parent.sessionId);
  if (parentName === undefined) return undefined;
  const parent = registry.get(parentName);
  const child = [...(parent.children?.values() ?? [])].find((candidate) => {
    const candidateSandbox = candidate.sandbox ?? (state.providerName === "default" ? candidate.dynamicToolSandbox?.() : undefined);
    return candidateSandbox?.providerName === state.providerName;
  });
  const childSandbox = child?.sandbox ?? (state.providerName === "default" ? child?.dynamicToolSandbox?.() : undefined);
  if (childSandbox === undefined) return undefined;
  const opened = await childSandbox.open(state.sessionId, state);
  return { sandbox: opened.sandbox, close: () => opened.close() };
}

function createSandboxStore(
  options: SandboxToolArtifactStoreOptions,
  registry?: AgentRegistry,
): ToolArtifactStore {
  const rootDir = (options.directory ?? DEFAULT_DIRECTORY).replace(/\/+$/, "") || DEFAULT_DIRECTORY;
  const cacheLimit = options.cacheBytes ?? DEFAULT_CACHE_BYTES;
  const cache = new Map<string, CachedArtifact>();
  let cachedBytes = 0;
  const queues = new Map<string, Promise<void>>();

  const scopeDirOf = (scope: string) =>
    `${rootDir}/${createHash("sha256").update(scope).digest("hex").slice(0, 32)}`;
  const leasePathOf = (dir: string) => `${dir}/lease.json`;
  const descriptorPathOf = (dir: string, handle: string) => `${dir}/${handle}.json`;
  const dataPathOf = (dir: string, handle: string) => `${dir}/${handle}.bin`;
  const releasedPathOf = (dir: string, handle: string) => `${dir}/${handle}.released`;
  const cacheKeyOf = (scope: string, handle: string) => `${scope}\0${handle}`;

  const cacheDelete = (key: string) => {
    const entry = cache.get(key);
    if (entry === undefined) return;
    cache.delete(key);
    cachedBytes -= entry.bytes.byteLength;
  };

  const cacheEvictScope = (scope: string) => {
    for (const [key, entry] of cache) {
      if (entry.scope === scope) cacheDelete(key);
    }
  };

  const cacheSet = (scope: string, descriptor: ToolArtifact, bytes: Uint8Array, expiresAt: number) => {
    if (cacheLimit <= 0 || bytes.byteLength > cacheLimit) return;
    const key = cacheKeyOf(scope, descriptor.handle);
    cacheDelete(key);
    cache.set(key, { scope, descriptor, bytes: new Uint8Array(bytes), expiresAt });
    cachedBytes += bytes.byteLength;
    for (const oldest of cache.keys()) {
      if (cachedBytes <= cacheLimit) break;
      cacheDelete(oldest);
    }
  };

  const cacheGet = (scope: string, handle: string, now: number): ToolArtifactObject | undefined => {
    const key = cacheKeyOf(scope, handle);
    const entry = cache.get(key);
    if (entry === undefined) return undefined;
    if (entry.expiresAt <= now) {
      cacheDelete(key);
      return undefined;
    }
    cache.delete(key);
    cache.set(key, entry);
    return { descriptor: entry.descriptor, bytes: entry.bytes };
  };

  const serialized = async <T>(scope: string, run: () => Promise<T>): Promise<T> => {
    const previous = queues.get(scope) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queued = previous.then(() => current);
    queues.set(scope, queued);
    await previous;
    try {
      return await run();
    } finally {
      release();
      if (queues.get(scope) === queued) queues.delete(scope);
    }
  };

  const withSandbox = async <T>(
    scope: string,
    signal: AbortSignal | undefined,
    run: (sandbox: SandboxSession) => Promise<T>,
  ): Promise<T | undefined> => {
    signal?.throwIfAborted();
    if (options.resolveSandbox !== undefined) {
      const resolved = await options.resolveSandbox(scope, signal);
      if (resolved === undefined) return undefined;
      try {
        return await run(resolved.sandbox);
      } finally {
        await resolved.close?.().catch(() => undefined);
      }
    }
    const active = await contextStorage.getStore()?.get(SandboxKey)?.get().catch(() => undefined);
    if (active !== undefined && active !== null) {
      return await run(active);
    }
    if (registry === undefined) return undefined;
    const resolved = await resolveFromRegistry(registry, scope, signal);
    if (resolved === undefined) return undefined;
    try {
      return await run(resolved.sandbox);
    } finally {
      await resolved.close?.().catch(() => undefined);
    }
  };

  const readActiveDescriptors = async (
    sandbox: SandboxSession,
    dir: string,
    now: number,
    signal?: AbortSignal,
  ): Promise<ToolArtifact[]> => {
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
    if (result.exitCode !== 0) return [];
    const active: ToolArtifact[] = [];
    for (const line of result.stdout.split("\n")) {
      const trimmed = line.trim();
      if (trimmed === "") continue;
      const parsed = parseDescriptor(trimmed);
      if (parsed !== undefined) active.push(parsed);
    }
    return active;
  };

  const store: ToolArtifactStore = {
    async put(scope, { descriptor, bytes }: ToolArtifactObject, expiresAt: number, quota: Readonly<ToolArtifactQuota>) {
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
            if (item.kind !== descriptor.kind) continue;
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
          throw new Error(
            "sandboxToolArtifactStore requires a session with an active sandbox. Configure a shared ToolArtifactStore for agents without a sandbox."
          );
        }
      });
    },

    async read(scope, handle) {
      const now = Date.now();
      const hit = cacheGet(scope, handle, now);
      if (hit !== undefined) return hit;
      return await withSandbox(scope, undefined, async (sandbox) => {
        const dir = scopeDirOf(scope);
        const lease = parseLease(await sandbox.readTextFile({ path: leasePathOf(dir) }));
        if (lease === undefined || lease.expiresAt <= now) return undefined;
        const releasedExpiry = parseReleaseExpiry(await sandbox.readTextFile({ path: releasedPathOf(dir, handle) }));
        if (releasedExpiry !== undefined && releasedExpiry <= now) return undefined;
        const descriptor = parseDescriptor(await sandbox.readTextFile({ path: descriptorPathOf(dir, handle) }));
        if (descriptor === undefined) return undefined;
        const bytes = await sandbox.readBinaryFile({ path: dataPathOf(dir, handle) });
        if (bytes === null) return undefined;
        const plain = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const effectiveExpiry = releasedExpiry === undefined ? lease.expiresAt : Math.min(lease.expiresAt, releasedExpiry);
        cacheSet(scope, descriptor, plain, effectiveExpiry);
        return { descriptor, bytes: plain };
      });
    },

    async releaseMedia(scope, handles, signal) {
      signal.throwIfAborted();
      if (handles.length === 0) return;
      await serialized(scope, async () => {
        cacheEvictScope(scope);
        await withSandbox(scope, signal, async (sandbox) => {
          const dir = scopeDirOf(scope);
          const now = Date.now();
          const lease = parseLease(await sandbox.readTextFile({ path: leasePathOf(dir), signal }));
          if (lease === undefined || lease.expiresAt <= now) return;
          for (const handle of handles) {
            signal.throwIfAborted();
            const descriptor = parseDescriptor(await sandbox.readTextFile({ path: descriptorPathOf(dir, handle), signal }));
            if (descriptor === undefined || descriptor.kind !== "media") continue;
            const existingRelease = await sandbox.readTextFile({ path: releasedPathOf(dir, handle), signal });
            if (existingRelease !== null) continue;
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
        if (operation === "close") cacheEvictScope(scope);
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
            if (lease === undefined || lease.closed) return;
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
    [SANDBOX_STORE_BINDER]: ((nextRegistry: AgentRegistry) => createSandboxStore(options, nextRegistry)) satisfies StoreBinder,
  });
}

export function sandboxToolArtifactStore(options: SandboxToolArtifactStoreOptions = {}): ToolArtifactStore {
  return createSandboxStore(options);
}

export function bindToolArtifactStorage(
  storage: ToolArtifactStorage | undefined,
  registry: AgentRegistry,
): ToolArtifactStorage | undefined {
  if (storage === undefined) return undefined;
  const binder = Reflect.get(storage.store, SANDBOX_STORE_BINDER) as StoreBinder | undefined;
  return typeof binder === "function" ? { ...storage, store: binder(registry) } : storage;
}
