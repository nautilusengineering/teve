import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime } from "@temporalio/worker";
import { convertArrayToReadableStream, MockLanguageModelV4, MockProviderV4 } from "ai/test";
import { describe, expect, test } from "vitest";
import {
  ArtifactBlobPreconditionError,
  blobToolArtifactStore,
  type ArtifactBlobDriver,
  type ArtifactBlobObject,
} from "../src/blob-tool-artifacts.js";
import { sendMessage } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { localToolArtifactStore } from "../src/local-tool-artifacts.js";
import {
  postgresToolArtifactStore,
  type ArtifactBlobBackend,
  type PostgresPoolLike,
  type PostgresQueryResult,
  type PostgresTransactionClient,
} from "../src/postgres-tool-artifacts.js";
import { sandboxToolArtifactStore } from "../src/sandbox-tool-artifacts.js";
import { storeToolArtifact, verifyToolArtifactStore } from "../src/tool-artifacts.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDaQAAAAASUVORK5CYII=";
const pngBytes = Buffer.from(png, "base64");
type Part = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>["stream"] extends ReadableStream<infer P> ? P : never;

function createInMemoryBlobDriver(): ArtifactBlobDriver & { keys(): string[] } {
  const objects = new Map<string, { bytes: Uint8Array; etag: string }>();
  let version = 0;
  return {
    keys: () => [...objects.keys()],
    async put(key, bytes, options) {
      options.signal?.throwIfAborted();
      const existing = objects.get(key);
      if (options.ifNoneMatch === "*" && existing !== undefined) {
        throw new ArtifactBlobPreconditionError(`Object ${key} already exists.`);
      }
      if (options.ifMatch !== undefined && existing?.etag !== options.ifMatch) {
        throw new ArtifactBlobPreconditionError(`ETag mismatch for ${key}.`);
      }
      version += 1;
      const etag = `"v${version}"`;
      objects.set(key, { bytes: new Uint8Array(bytes), etag });
      return { etag };
    },
    async get(key, signal): Promise<ArtifactBlobObject | undefined> {
      signal?.throwIfAborted();
      const existing = objects.get(key);
      return existing === undefined ? undefined : { bytes: new Uint8Array(existing.bytes), etag: existing.etag };
    },
    async delete(keys, signal) {
      signal?.throwIfAborted();
      for (const key of keys) objects.delete(key);
    },
    async list(prefix, signal) {
      signal?.throwIfAborted();
      return [...objects.keys()].filter((key) => key.startsWith(prefix));
    },
  };
}

interface FakeLeaseRow {
  scope: string;
  expires: number;
  closed: boolean;
}

interface FakeArtifactRow {
  scope: string;
  handle: string;
  kind: string;
  descriptor: string;
  size_bytes: number;
  bytes: Uint8Array | null;
  blob_key: string | null;
  released_expires: number | null;
}

function createFakePostgresPool(): PostgresPoolLike {
  let leases = new Map<string, FakeLeaseRow>();
  let artifacts = new Map<string, FakeArtifactRow>();
  let txLock: Promise<void> = Promise.resolve();
  const artifactKey = (scope: string, handle: string) => `${scope}\0${handle}`;

  const runQuery = (
    state: { leases: Map<string, FakeLeaseRow>; artifacts: Map<string, FakeArtifactRow> },
    text: string,
    values: readonly unknown[] = [],
  ): PostgresQueryResult => {
    const sql = text.replace(/\s+/g, " ").trim();
    if (sql.startsWith("CREATE TABLE") || sql.startsWith("CREATE INDEX")) return { rows: [], rowCount: 0 };

    if (sql.startsWith("SELECT a.blob_key FROM") && sql.includes("WHERE a.scope = $1")) {
      const [scope, now] = values as [string, number];
      const rows = [...state.artifacts.values()]
        .filter((row) => {
          const lease = state.leases.get(row.scope);
          return (
            row.scope === scope &&
            row.blob_key !== null &&
            lease !== undefined &&
            (lease.expires <= now || (row.released_expires !== null && row.released_expires <= now))
          );
        })
        .map((row) => ({ blob_key: row.blob_key }));
      return { rows, rowCount: rows.length };
    }

    if (sql.startsWith("SELECT a.blob_key FROM")) {
      const [now] = values as [number];
      const rows = [...state.artifacts.values()]
        .filter((row) => {
          const lease = state.leases.get(row.scope);
          return (
            row.blob_key !== null &&
            lease !== undefined &&
            (lease.expires <= now || (row.released_expires !== null && row.released_expires <= now))
          );
        })
        .map((row) => ({ blob_key: row.blob_key }));
      return { rows, rowCount: rows.length };
    }

    if (sql.includes("_leases") && sql.startsWith("DELETE FROM") && sql.includes("scope = $1")) {
      const [scope, now] = values as [string, number];
      const lease = state.leases.get(scope);
      if (lease !== undefined && lease.expires <= now) {
        state.leases.delete(scope);
        for (const [key, row] of state.artifacts) {
          if (row.scope === scope) state.artifacts.delete(key);
        }
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }

    if (sql.includes("_leases") && sql.startsWith("DELETE FROM")) {
      const [now] = values as [number];
      let removed = 0;
      for (const [scope, lease] of state.leases) {
        if (lease.expires <= now) {
          state.leases.delete(scope);
          removed += 1;
          for (const [key, row] of state.artifacts) {
            if (row.scope === scope) state.artifacts.delete(key);
          }
        }
      }
      return { rows: [], rowCount: removed };
    }

    if (sql.includes("_artifacts") && sql.startsWith("DELETE FROM") && sql.includes("scope = $1")) {
      const [scope, now] = values as [string, number];
      let removed = 0;
      for (const [key, row] of state.artifacts) {
        if (row.scope === scope && row.released_expires !== null && row.released_expires <= now) {
          state.artifacts.delete(key);
          removed += 1;
        }
      }
      return { rows: [], rowCount: removed };
    }

    if (sql.includes("_artifacts") && sql.startsWith("DELETE FROM")) {
      const [now] = values as [number];
      let removed = 0;
      for (const [key, row] of state.artifacts) {
        if (row.released_expires !== null && row.released_expires <= now) {
          state.artifacts.delete(key);
          removed += 1;
        }
      }
      return { rows: [], rowCount: removed };
    }

    if (sql.includes("_leases") && sql.startsWith("INSERT INTO") && sql.includes("RETURNING expires")) {
      const [scope, expires] = values as [string, number];
      const existing = state.leases.get(scope);
      if (existing === undefined) {
        state.leases.set(scope, { scope, expires, closed: false });
        return { rows: [{ expires: String(expires) }], rowCount: 1 };
      }
      if (existing.closed) return { rows: [], rowCount: 0 };
      existing.expires = Math.max(existing.expires, expires);
      return { rows: [{ expires: String(existing.expires) }], rowCount: 1 };
    }

    if (sql.includes("_leases") && sql.startsWith("INSERT INTO") && sql.includes("closed = TRUE")) {
      const [scope, expires] = values as [string, number];
      const existing = state.leases.get(scope);
      if (existing === undefined) {
        state.leases.set(scope, { scope, expires, closed: true });
      } else {
        existing.expires = Math.min(existing.expires, expires);
        existing.closed = true;
      }
      return { rows: [], rowCount: 1 };
    }

    if (/^UPDATE\s+\S*_leases\b/.test(sql)) {
      const [expires, scope] = values as [number, string];
      const existing = state.leases.get(scope);
      if (existing !== undefined && !existing.closed) {
        existing.expires = Math.max(existing.expires, expires);
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }

    if (sql.startsWith("SELECT released_expires FROM")) {
      const [scope, handle] = values as [string, string];
      const row = state.artifacts.get(artifactKey(scope, handle));
      return row === undefined ? { rows: [], rowCount: 0 } : { rows: [{ released_expires: row.released_expires }], rowCount: 1 };
    }

    if (sql.startsWith("SELECT COUNT(*)::int AS count")) {
      const [scope, kind] = values as [string, string];
      let count = 0;
      let size = 0;
      for (const row of state.artifacts.values()) {
        if (row.scope === scope && row.kind === kind && row.released_expires === null) {
          count += 1;
          size += row.size_bytes;
        }
      }
      return { rows: [{ count, size: String(size) }], rowCount: 1 };
    }

    if (sql.includes("_artifacts") && sql.startsWith("INSERT INTO")) {
      const [scope, handle, kind, descriptor, sizeBytes, bytes, blobKey] = values as [
        string,
        string,
        string,
        string,
        number,
        Uint8Array | null,
        string | null,
      ];
      const key = artifactKey(scope, handle);
      const existing = state.artifacts.get(key);
      if (existing !== undefined) {
        existing.released_expires = null;
      } else {
        state.artifacts.set(key, {
          scope,
          handle,
          kind,
          descriptor,
          size_bytes: sizeBytes,
          bytes: bytes === null ? null : new Uint8Array(bytes),
          blob_key: blobKey,
          released_expires: null,
        });
      }
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith("SELECT a.descriptor, a.bytes, a.blob_key")) {
      const [scope, handle, now] = values as [string, string, number];
      const lease = state.leases.get(scope);
      const row = state.artifacts.get(artifactKey(scope, handle));
      if (
        lease === undefined ||
        row === undefined ||
        lease.expires <= now ||
        (row.released_expires !== null && row.released_expires <= now)
      ) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [{ descriptor: row.descriptor, bytes: row.bytes, blob_key: row.blob_key }], rowCount: 1 };
    }

    if (/^UPDATE\s+\S*_artifacts\b/.test(sql)) {
      const [scope, handles] = values as [string, readonly string[]];
      const lease = state.leases.get(scope);
      if (lease === undefined) return { rows: [], rowCount: 0 };
      let updated = 0;
      for (const handle of handles) {
        const row = state.artifacts.get(artifactKey(scope, handle));
        if (row !== undefined && row.kind === "media" && row.released_expires === null) {
          row.released_expires = lease.expires;
          updated += 1;
        }
      }
      return { rows: [], rowCount: updated };
    }

    throw new Error(`Unsupported query in fake Postgres pool: ${sql}`);
  };

  return {
    async query<Row = Record<string, unknown>>(text: string, values?: readonly unknown[]) {
      return runQuery({ leases, artifacts }, text, values) as PostgresQueryResult<Row>;
    },
    async connect(): Promise<PostgresTransactionClient> {
      let releaseLock: (() => void) | undefined;
      let snapshot: { leases: Map<string, FakeLeaseRow>; artifacts: Map<string, FakeArtifactRow> } | undefined;
      return {
        async query<Row = Record<string, unknown>>(text: string, values?: readonly unknown[]) {
          const cmd = text.trim().toUpperCase();
          if (cmd === "BEGIN") {
            const prev = txLock;
            txLock = new Promise<void>((resolve) => {
              releaseLock = resolve;
            });
            await prev;
            snapshot = {
              leases: new Map([...leases].map(([k, v]) => [k, { ...v }])),
              artifacts: new Map([...artifacts].map(([k, v]) => [k, { ...v }])),
            };
            return { rows: [], rowCount: 0 } as PostgresQueryResult<Row>;
          }
          if (cmd === "COMMIT") {
            if (snapshot !== undefined) {
              leases = snapshot.leases;
              artifacts = snapshot.artifacts;
              snapshot = undefined;
            }
            releaseLock?.();
            releaseLock = undefined;
            return { rows: [], rowCount: 0 } as PostgresQueryResult<Row>;
          }
          if (cmd === "ROLLBACK") {
            snapshot = undefined;
            releaseLock?.();
            releaseLock = undefined;
            return { rows: [], rowCount: 0 } as PostgresQueryResult<Row>;
          }
          return runQuery(snapshot ?? { leases, artifacts }, text, values) as PostgresQueryResult<Row>;
        },
        release() {
          snapshot = undefined;
          releaseLock?.();
          releaseLock = undefined;
        },
      };
    },
  };
}

describe("ToolArtifactStore conformance across all built-in stores", () => {
  test("localToolArtifactStore passes verifyToolArtifactStore", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "teve-conform-local-"));
    try {
      await verifyToolArtifactStore(() => localToolArtifactStore(dir));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("blobToolArtifactStore passes verifyToolArtifactStore with ETag CAS and sweeps expired objects", async () => {
    const driver = createInMemoryBlobDriver();
    await verifyToolArtifactStore(() => blobToolArtifactStore(driver));
    const store = blobToolArtifactStore(driver, { prefix: "sweep-test" });
    const scope = JSON.stringify(["p", "default", "teve:agent:exp", "r1"]);
    await storeToolArtifact(store, scope, pngBytes, { kind: "media", mediaType: "image/png" }, Date.now() - 10);
    expect(driver.keys().some((key) => key.startsWith("sweep-test/"))).toBe(true);
    await store.sweep();
    expect(driver.keys().filter((key) => key.startsWith("sweep-test/"))).toEqual([]);
  });

  test("postgresToolArtifactStore passes verifyToolArtifactStore in BYTEA mode and blob-offload mode", async () => {
    await verifyToolArtifactStore(() => postgresToolArtifactStore(createFakePostgresPool(), { sweepIntervalMs: 0 }));

    const blobMap = new Map<string, Uint8Array>();
    const blobs: ArtifactBlobBackend = {
      async put(key, bytes) {
        blobMap.set(key, new Uint8Array(bytes));
      },
      async get(key) {
        const found = blobMap.get(key);
        return found === undefined ? undefined : new Uint8Array(found);
      },
      async delete(keys) {
        for (const key of keys) blobMap.delete(key);
      },
    };
    const pool = createFakePostgresPool();
    await verifyToolArtifactStore(() =>
      postgresToolArtifactStore(pool, { blobs, tablePrefix: "custom_art", sweepIntervalMs: 0 }),
    );
    const store = postgresToolArtifactStore(pool, { blobs, tablePrefix: "sweep_art", sweepIntervalMs: 0 });
    const expiredScope = JSON.stringify(["p", "default", "teve:agent:pg-exp", "r1"]);
    await storeToolArtifact(store, expiredScope, pngBytes, { kind: "media", mediaType: "image/png" }, Date.now() - 10);
    const beforeSweep = blobMap.size;
    await store.sweep();
    expect(blobMap.size).toBeLessThan(beforeSweep);
    store.close();
  });

  test("sandboxToolArtifactStore passes verifyToolArtifactStore against a real just-bash sandbox", async () => {
    const root = copyFixture("sandbox");
    const registry = new AgentRegistry(root);
    expect(await registry.load()).toEqual([]);
    const opened = await registry.get("coder").sandbox!.open("conformance-session", null);
    try {
      await verifyToolArtifactStore(() =>
        sandboxToolArtifactStore({
          resolveSandbox: async () => ({ sandbox: opened.sandbox }),
        }),
      );
    } finally {
      await opened.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test("sandboxToolArtifactStore hydrates read_file images across a fresh worker replica via teve.config.ts", async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  const root = copyFixture("sandbox");
  const dir = path.join(root, "agents/coder/agent");
  writeFileSync(
    path.join(dir, "agent.ts"),
    'import { defineAgent } from "@nautilusengineering/teve"; export default defineAgent({ model: "claude-sonnet-4-6" });',
  );
  writeFileSync(path.join(dir, "sandbox/workspace/chart.png"), pngBytes);
  writeFileSync(
    path.join(root, "teve.config.ts"),
    `import { defineConfig } from "@nautilusengineering/teve";
     import { sandboxToolArtifactStore } from "@nautilusengineering/teve/tool-artifacts";
     export default defineConfig({
       toolArtifacts: { project: "sandbox-media", store: sandboxToolArtifactStore({ cacheBytes: 0 }) },
     });`,
  );

  const usage = {
    inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  };
  const makeModel = () =>
    new MockLanguageModelV4({
      provider: "anthropic.messages",
      modelId: "claude-sonnet-4-6",
      async doStream({ prompt }) {
        const last = prompt.at(-1);
        const askRead = last?.role === "user" && last.content.some((part) => part.type === "text" && part.text === "read chart");
        const body: Part[] = askRead
          ? [{ type: "tool-call", toolName: "read_file", toolCallId: "chart-call", input: JSON.stringify({ filePath: "chart.png" }) }]
          : [{ type: "text-start", id: "answer" }, { type: "text-delta", id: "answer", delta: "saw chart" }, { type: "text-end", id: "answer" }];
        return {
          stream: convertArrayToReadableStream<Part>([
            { type: "stream-start", warnings: [] },
            ...body,
            { type: "finish", finishReason: { unified: askRead ? "tool-calls" : "stop", raw: undefined }, usage },
          ]),
        };
      },
    });

  const environment = await TestWorkflowEnvironment.createLocal({
    server: { executable: { type: "existing-path", path: temporalCliPath()! } },
  });
  try {
    const registryA = new AgentRegistry(root);
    expect(await registryA.load()).toEqual([]);
    const modelA = makeModel();
    const workerA = await createTeveWorker({
      root,
      registry: registryA,
      connection: environment.nativeConnection,
      taskQueue: "sandbox-artifacts-q",
      provider: new MockProviderV4({ languageModels: { [modelA.modelId]: modelA } }),
    });
    const ref = { agent: "coder", session: "cross-worker-sandbox", taskQueue: "sandbox-artifacts-q" };
    await workerA.runUntil(async () => {
      const turn1 = [];
      for await (const event of sendMessage(environment.client, { ...ref, text: "read chart" })) turn1.push(event);
      expect(JSON.stringify(turn1)).not.toContain(png);
      expect(turn1.find((event) => event.type === "tool.result")?.output).toMatchObject({
        type: "tool-artifact-result",
        attachments: [{ mediaType: "image/png", filename: "chart.png" }],
      });
      const image = { type: "file", mediaType: "image/png", data: { type: "data", data: new Uint8Array(pngBytes) } };
      expect(modelA.doStreamCalls.at(-1)?.prompt).toContainEqual(
        expect.objectContaining({
          role: "tool",
          content: [expect.objectContaining({ output: { type: "content", value: expect.arrayContaining([expect.objectContaining(image)]) } })],
        }),
      );
    });

    const registryB = new AgentRegistry(root);
    expect(await registryB.load()).toEqual([]);
    const modelB = makeModel();
    const workerB = await createTeveWorker({
      root,
      registry: registryB,
      connection: environment.nativeConnection,
      taskQueue: "sandbox-artifacts-q",
      provider: new MockProviderV4({ languageModels: { [modelB.modelId]: modelB } }),
    });
    await workerB.runUntil(async () => {
      const turn2 = [];
      for await (const event of sendMessage(environment.client, { ...ref, text: "describe chart again" })) turn2.push(event);
      expect(JSON.stringify(turn2)).not.toContain(png);
      const image = { type: "file", mediaType: "image/png", data: { type: "data", data: new Uint8Array(pngBytes) } };
      expect(modelB.doStreamCalls.at(-1)?.prompt).toContainEqual(
        expect.objectContaining({
          role: "tool",
          content: [expect.objectContaining({ output: { type: "content", value: expect.arrayContaining([expect.objectContaining(image)]) } })],
        }),
      );
    });
  } finally {
    await environment.teardown();
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

test("@nautilusengineering/teve/tool-artifacts exports all shared stores without loading sqlite", async () => {
  const mod = await import("@nautilusengineering/teve/tool-artifacts");
  expect(Object.keys(mod)).toEqual(
    expect.arrayContaining([
      "resolveToolArtifact",
      "sandboxToolArtifactStore",
      "postgresToolArtifactStore",
      "blobToolArtifactStore",
      "ArtifactBlobPreconditionError",
      "verifyToolArtifactStore",
    ]),
  );
  expect("localToolArtifactStore" in mod).toBe(false);
});
