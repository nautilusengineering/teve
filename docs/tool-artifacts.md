# Tool artifact storage

teve keeps tool media (images and PDFs from `read_file` or `toolOutputPart.file` / `fileUrl`) and oversized client tool JSON out of Temporal workflow history. The workflow records only a compact handle; workers hydrate bytes from a `ToolArtifactStore` at the model boundary and hosts can serve bytes via `resolveToolArtifact`.

## Configure `toolArtifacts`

Set `toolArtifacts` in `teve.config.ts` (used by `teve start`, `teve deploy`, and `createTeveWorker`) or pass it directly to `createTeveWorker({ toolArtifacts })` to override the project config:

```ts
// teve.config.ts
import { defineConfig } from "@nautilusengineering/teve";
import { postgresToolArtifactStore } from "@nautilusengineering/teve/tool-artifacts";
import { Pool } from "pg";

export default defineConfig({
  toolArtifacts: {
    project: "my-project",
    store: postgresToolArtifactStore(new Pool({ connectionString: process.env.DATABASE_URL })),
  },
});
```

- Every worker polling a project's task queues must share the same `project` identifier and backing store.
- `teve dev` automatically wires `localToolArtifactStore(".teve/artifacts")` when `teve.config.ts` does not configure `toolArtifacts`.
- `teve start` leaves `toolArtifacts` unset unless configured; binary `read_file` calls degrade to file metadata and explicit `toolOutputPart.file` projections return a model error.

## Built-in stores

All built-in stores implement the same `ToolArtifactStore` interface so you can swap backends without changing agent or tool code.

| Store | Import from | Multi-worker | Works without sandbox | Best for |
| --- | --- | --- | --- | --- |
| `localToolArtifactStore(dir)` | `@nautilusengineering/teve/worker` | No (single host) | Yes | Local development (`teve dev`) and single-host workers. |
| `sandboxToolArtifactStore(opts?)` | `@nautilusengineering/teve/tool-artifacts` | Yes (with remote sandbox) | No | Agents that always run on a remote sandbox (Vercel Sandbox, Boat) and want zero extra database. |
| `postgresToolArtifactStore(pool, opts?)` | `@nautilusengineering/teve/tool-artifacts` | Yes | Yes | Production multi-replica deployments that already run Postgres (with optional blob byte offloading). |
| `blobToolArtifactStore(driver, opts?)` | `@nautilusengineering/teve/tool-artifacts` | Yes | Yes | Zero-database production deployments using S3, R2, GCS, or Vercel Blob. |

### `sandboxToolArtifactStore()`

Stores artifacts inside each session's sandbox under `/tmp/.teve/artifacts/<scopeHash>/` using per-handle immutable files (`<handle>.bin`, `<handle>.json`) and a 64 MiB in-process LRU cache:

```ts
import { defineConfig } from "@nautilusengineering/teve";
import { sandboxToolArtifactStore } from "@nautilusengineering/teve/tool-artifacts";

export default defineConfig({
  toolArtifacts: {
    project: "my-project",
    store: sandboxToolArtifactStore(),
  },
});
```

- `createTeveWorker` automatically binds the store to the worker's `AgentRegistry`.
- During tool execution, writes reuse the active sandbox handle. On a cache miss during model hydration (for example, on a second worker replica), the store queries the workflow's `sandboxState`, opens the session's remote sandbox, and verifies the SHA-256 handle digest against the bytes read back.
- Single-host sandboxes (`just-bash`, local Docker) cannot be opened from another machine; use a remote sandbox provider for multi-instance workers.
- `sandboxToolArtifactStore()` requires a session with a sandbox and is intended for model hydration; if an HTTP host needs offline `resolveToolArtifact` downloads without waking a sandbox, swap to `postgresToolArtifactStore` or `blobToolArtifactStore`.

### `postgresToolArtifactStore(pool, options?)`

Accepts any `pg.Pool`-compatible client (`{ query, connect }`) with zero database dependencies bundled in `teve`:

```ts
import { postgresToolArtifactStore } from "@nautilusengineering/teve/tool-artifacts";
import { Pool } from "pg";

const store = postgresToolArtifactStore(new Pool({ connectionString: process.env.DATABASE_URL }), {
  schema: "public",
  tablePrefix: "teve_artifact",
  sweepIntervalMs: 60_000,
});
```

- Creates `<tablePrefix>_leases` and `<tablePrefix>_artifacts` on first use and enforces atomic scope leases, quotas, and `releaseMedia` inside Postgres transactions.
- Pass `blobs: { put, get, delete }` to store immutable bytes in S3, R2, or Vercel Blob while keeping leases and quotas transactional in Postgres.
- Call `store.close()` on worker shutdown to stop the background sweep timer.

### `blobToolArtifactStore(driver, options?)`

Stores immutable object bytes under `<prefix>/<scopeHash>/objects/<handle>` and scope lease metadata in `<prefix>/<scopeHash>/lease.json`, using conditional writes (`ifMatch` / `ifNoneMatch: "*"`) with retry on precondition failures:

```ts
import { ArtifactBlobPreconditionError, blobToolArtifactStore } from "@nautilusengineering/teve/tool-artifacts";

const store = blobToolArtifactStore({
  async put(key, bytes, { contentType, ifMatch, ifNoneMatch, signal }) {
    // Call S3 / R2 / GCS / Vercel Blob; throw ArtifactBlobPreconditionError on 412.
  },
  async get(key, signal) {
    // Return { bytes, etag } or undefined when missing.
  },
  async delete(keys, signal) {
    // Delete the listed keys.
  },
  async list(prefix, signal) {
    // Optional: enables store.sweep() for expired scopes alongside bucket lifecycle rules.
  },
});
```

Drivers that return ETags and enforce `ifMatch` / `ifNoneMatch` get strict atomic quotas and lease fencing across concurrent workers. Pair with bucket lifecycle rules (or periodic `store.sweep()`) to clean up terminated sessions.

## Claude Code

An agent with `harness: "claude-code"` receives a tool's PNG, JPEG, GIF, or WebP image when the worker has an artifact store. Claude Code cannot read a PDF from a tool, so the model gets a note that tells it to extract the text or convert the file to images.

Claude Code writes each image into its transcript twice, after it shrinks a large one. Before teve sends the transcript to the session workflow, it saves Claude Code's copy in the store and puts one line of text in its place. The next turn puts the same bytes back, so the model still sees the image and the prompt cache still matches. teve frees the tool's original from the quota as soon as the turn has the result, and frees the copies when a summary or a clear drops the transcript.

- Use a store that all workers share when you run more than one. A tool and the turn that called it can run on different workers.
- An image that the store no longer has becomes a note that asks the model to call the tool again.
- A turn that resumes after a worker stops tells the model which tool results had files that it did not see.
- A worker on an earlier version of teve reads the line of text in place of the image.

## Custom stores and conformance testing

Any backend (Redis, Convex, DynamoDB, etc.) can implement the four-method `ToolArtifactStore` interface from `@nautilusengineering/teve/tool-artifacts`. Keep in mind that `quota.maxObjects` is `Infinity` for `media` (do not serialize `quota` directly through JSON without handling `Infinity`).

Verify a custom store against every `teve` invariant with `verifyToolArtifactStore`:

```ts
import { verifyToolArtifactStore } from "@nautilusengineering/teve/tool-artifacts";

test("custom artifact store passes teve conformance", async () => {
  await verifyToolArtifactStore(() => createMyArtifactStore());
});
```

`verifyToolArtifactStore` checks scope isolation, idempotent writes, concurrent 24 MiB media quota enforcement, separate result quotas, `releaseMedia` pre-release expiry retention, quota re-reservation on re-write, and closed-lease fencing.

## Serving artifacts to clients

`@nautilusengineering/teve/tool-artifacts` loads neither `@temporalio/worker` nor `node:sqlite`, so web or API hosts can import `resolveToolArtifact` safely:

```ts
import { resolveToolArtifact } from "@nautilusengineering/teve/tool-artifacts";

const artifact = await resolveToolArtifact(
  { project: "my-project", store },
  { namespace: "default", workflowId, firstRunId },
  handle,
);
```

Always authorize session access and supply the verified `(namespace, workflowId, firstRunId)` execution chain on the server before calling `resolveToolArtifact`.
