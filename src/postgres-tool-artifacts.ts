import { createHash } from "node:crypto";
import type { ToolArtifact, ToolArtifactObject, ToolArtifactQuota, ToolArtifactStore } from "./tool-artifacts.js";

export interface PostgresQueryResult<Row = Record<string, unknown>> {
  readonly rows: readonly Row[];
  readonly rowCount?: number | null;
}

export interface PostgresQueryClient {
  query<Row = Record<string, unknown>>(text: string, values?: readonly unknown[]): Promise<PostgresQueryResult<Row>>;
}

export interface PostgresTransactionClient extends PostgresQueryClient {
  release(): void;
}

export interface PostgresPoolLike extends PostgresQueryClient {
  connect(): Promise<PostgresTransactionClient>;
}

export interface ArtifactBlobBackend {
  put(key: string, bytes: Uint8Array, contentType: string, signal?: AbortSignal): Promise<void>;
  get(key: string, signal?: AbortSignal): Promise<Uint8Array | undefined>;
  delete(keys: readonly string[], signal?: AbortSignal): Promise<void>;
}

export interface PostgresToolArtifactStoreOptions {
  schema?: string;
  tablePrefix?: string;
  sweepIntervalMs?: number;
  blobs?: ArtifactBlobBackend;
  blobPrefix?: string;
}

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/i;

function assertIdentifier(value: string, label: string): string {
  if (!IDENTIFIER.test(value)) {
    throw new Error(`Invalid Postgres ${label} "${value}". Use letters, digits, and underscores only.`);
  }
  return value;
}

function normalizeBlobPrefix(value: string): string {
  const cleaned = value.replace(/^\/+|\/+$/g, "");
  if (cleaned === "") throw new Error("blobPrefix cannot be empty.");
  return cleaned;
}

function asBytes(value: unknown): Uint8Array | undefined {
  if (value instanceof Uint8Array) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return undefined;
}

export function postgresToolArtifactStore(
  pool: PostgresPoolLike,
  options: PostgresToolArtifactStoreOptions = {},
): ToolArtifactStore & { sweep(): Promise<void>; close(): void } {
  const schema = assertIdentifier(options.schema ?? "public", "schema");
  const prefix = assertIdentifier(options.tablePrefix ?? "teve_artifact", "tablePrefix");
  const leasesTable = `"${schema}"."${prefix}_leases"`;
  const artifactsTable = `"${schema}"."${prefix}_artifacts"`;
  const leasesIndex = `"${prefix}_leases_expires_idx"`;
  const releasedIndex = `"${prefix}_artifacts_released_idx"`;
  const blobs = options.blobs;
  const blobPrefix = normalizeBlobPrefix(options.blobPrefix ?? "teve-artifacts");
  const sweepIntervalMs = options.sweepIntervalMs ?? 60_000;

  let initialized: Promise<void> | undefined;
  const ensureSchema = () => {
    if (initialized !== undefined) return initialized;
    initialized = (async () => {
      await pool.query(
        `CREATE TABLE IF NOT EXISTS ${leasesTable} (
          scope TEXT PRIMARY KEY,
          expires BIGINT NOT NULL,
          closed BOOLEAN NOT NULL DEFAULT FALSE
        )`
      );
      await pool.query(
        `CREATE TABLE IF NOT EXISTS ${artifactsTable} (
          scope TEXT NOT NULL REFERENCES ${leasesTable}(scope) ON DELETE CASCADE,
          handle TEXT NOT NULL,
          kind TEXT NOT NULL,
          descriptor TEXT NOT NULL,
          size_bytes BIGINT NOT NULL,
          bytes BYTEA,
          blob_key TEXT,
          released_expires BIGINT,
          PRIMARY KEY (scope, handle)
        )`
      );
      await pool.query(`CREATE INDEX IF NOT EXISTS ${leasesIndex} ON ${leasesTable} (expires)`);
      await pool.query(
        `CREATE INDEX IF NOT EXISTS ${releasedIndex} ON ${artifactsTable} (released_expires) WHERE released_expires IS NOT NULL`
      );
    })().catch((error) => {
      initialized = undefined;
      throw error;
    });
    return initialized;
  };

  const withTransaction = async <T>(run: (client: PostgresTransactionClient) => Promise<T>): Promise<T> => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await run(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  };

  const blobKeyOf = (scope: string, handle: string) =>
    `${blobPrefix}/${createHash("sha256").update(scope).digest("hex").slice(0, 32)}/${handle}`;

  const collectAndSweepScope = async (client: PostgresQueryClient, scope: string, now: number): Promise<string[]> => {
    const expiredBlobs: string[] = [];
    if (blobs !== undefined) {
      const fromLease = await client.query<{ blob_key: string | null }>(
        `SELECT a.blob_key FROM ${artifactsTable} a JOIN ${leasesTable} l ON l.scope = a.scope
         WHERE a.scope = $1 AND a.blob_key IS NOT NULL AND (l.expires <= $2 OR a.released_expires <= $2)`,
        [scope, now],
      );
      for (const row of fromLease.rows) {
        if (typeof row.blob_key === "string") expiredBlobs.push(row.blob_key);
      }
    }
    await client.query(`DELETE FROM ${leasesTable} WHERE scope = $1 AND expires <= $2`, [scope, now]);
    await client.query(`DELETE FROM ${artifactsTable} WHERE scope = $1 AND released_expires <= $2`, [scope, now]);
    return expiredBlobs;
  };

  const deleteBlobs = async (keys: readonly string[]) => {
    if (blobs === undefined || keys.length === 0) return;
    await blobs.delete([...new Set(keys)]).catch(() => undefined);
  };

  const sweep = async (): Promise<void> => {
    await ensureSchema();
    const now = Date.now();
    const expiredBlobs = await withTransaction(async (client) => {
      const keys: string[] = [];
      if (blobs !== undefined) {
        const rows = await client.query<{ blob_key: string | null }>(
          `SELECT a.blob_key FROM ${artifactsTable} a JOIN ${leasesTable} l ON l.scope = a.scope
           WHERE a.blob_key IS NOT NULL AND (l.expires <= $1 OR a.released_expires <= $1)`,
          [now],
        );
        for (const row of rows.rows) {
          if (typeof row.blob_key === "string") keys.push(row.blob_key);
        }
      }
      await client.query(`DELETE FROM ${leasesTable} WHERE expires <= $1`, [now]);
      await client.query(`DELETE FROM ${artifactsTable} WHERE released_expires <= $1`, [now]);
      return keys;
    });
    await deleteBlobs(expiredBlobs);
  };

  const store: ToolArtifactStore = {
    async put(scope, { descriptor, bytes }: ToolArtifactObject, expiresAt: number, quota: Readonly<ToolArtifactQuota>) {
      await ensureSchema();
      const uploadedKey = blobs === undefined ? null : blobKeyOf(scope, descriptor.handle);
      if (blobs !== undefined && uploadedKey !== null) {
        await blobs.put(uploadedKey, bytes, descriptor.mediaType);
      }
      let existedBefore = false;
      let expiredBlobs: string[] = [];
      try {
        expiredBlobs = await withTransaction(async (client) => {
          const now = Date.now();
          const swept = await collectAndSweepScope(client, scope, now);
          const leaseResult = await client.query<{ expires: string | number }>(
            `INSERT INTO ${leasesTable} (scope, expires, closed) VALUES ($1, $2, FALSE)
             ON CONFLICT (scope) DO UPDATE
               SET expires = GREATEST(${leasesTable}.expires, EXCLUDED.expires)
               WHERE ${leasesTable}.closed = FALSE
             RETURNING expires`,
            [scope, expiresAt],
          );
          const existing = await client.query<{ released_expires: string | number | null }>(
            `SELECT released_expires FROM ${artifactsTable} WHERE scope = $1 AND handle = $2`,
            [scope, descriptor.handle],
          );
          existedBefore = existing.rows.length > 0;
          if (leaseResult.rows.length === 0) {
            throw new Error("The session's artifact lease is closed.");
          }
          if (existing.rows.length > 0 && existing.rows[0]?.released_expires === null) {
            return swept;
          }
          const usage = await client.query<{ count: string | number; size: string | number }>(
            `SELECT COUNT(*)::int AS count, COALESCE(SUM(size_bytes), 0)::bigint AS size
             FROM ${artifactsTable}
             WHERE scope = $1 AND kind = $2 AND released_expires IS NULL`,
            [scope, descriptor.kind],
          );
          const count = Number(usage.rows[0]?.count ?? 0);
          const size = Number(usage.rows[0]?.size ?? 0);
          if (count >= quota.maxObjects || size + bytes.byteLength > quota.maxBytes) {
            throw new Error("The session reached its artifact quota.");
          }
          await client.query(
            `INSERT INTO ${artifactsTable} (scope, handle, kind, descriptor, size_bytes, bytes, blob_key, released_expires)
             VALUES ($1, $2, $3, $4, $5, $6, $7, NULL)
             ON CONFLICT (scope, handle) DO UPDATE SET released_expires = NULL`,
            [
              scope,
              descriptor.handle,
              descriptor.kind,
              JSON.stringify(descriptor),
              bytes.byteLength,
              uploadedKey === null ? bytes : null,
              uploadedKey,
            ],
          );
          return swept;
        });
      } catch (error) {
        if (uploadedKey !== null && !existedBefore) await deleteBlobs([uploadedKey]);
        throw error;
      }
      await deleteBlobs(expiredBlobs);
    },

    async read(scope, handle) {
      await ensureSchema();
      const now = Date.now();
      const result = await pool.query<{ descriptor: string; bytes: unknown; blob_key: string | null }>(
        `SELECT a.descriptor, a.bytes, a.blob_key
         FROM ${artifactsTable} a
         JOIN ${leasesTable} l ON l.scope = a.scope
         WHERE a.scope = $1 AND a.handle = $2 AND l.expires > $3
           AND (a.released_expires IS NULL OR a.released_expires > $3)`,
        [scope, handle, now],
      );
      const row = result.rows[0];
      if (row === undefined) return undefined;
      const descriptor = JSON.parse(row.descriptor) as ToolArtifact;
      if (typeof row.blob_key === "string") {
        if (blobs === undefined) return undefined;
        const bytes = await blobs.get(row.blob_key);
        return bytes === undefined ? undefined : { descriptor, bytes };
      }
      const bytes = asBytes(row.bytes);
      return bytes === undefined ? undefined : { descriptor, bytes };
    },

    async releaseMedia(scope, handles, signal) {
      signal.throwIfAborted();
      if (handles.length === 0) return;
      await ensureSchema();
      signal.throwIfAborted();
      await pool.query(
        `UPDATE ${artifactsTable} a
         SET released_expires = l.expires
         FROM ${leasesTable} l
         WHERE a.scope = l.scope AND a.scope = $1 AND a.kind = 'media'
           AND a.released_expires IS NULL AND a.handle = ANY($2::text[])`,
        [scope, handles],
      );
    },

    async lease(scope, expiresAt, operation, signal) {
      signal.throwIfAborted();
      await ensureSchema();
      signal.throwIfAborted();
      const expiredBlobs = await withTransaction(async (client) => {
        const swept = await collectAndSweepScope(client, scope, Date.now());
        if (operation === "extend") {
          await client.query(
            `UPDATE ${leasesTable} SET expires = GREATEST(expires, $1) WHERE scope = $2 AND closed = FALSE`,
            [expiresAt, scope],
          );
        } else {
          await client.query(
            `INSERT INTO ${leasesTable} (scope, expires, closed) VALUES ($1, $2, TRUE)
             ON CONFLICT (scope) DO UPDATE
               SET expires = LEAST(${leasesTable}.expires, EXCLUDED.expires), closed = TRUE`,
            [scope, expiresAt],
          );
        }
        return swept;
      });
      await deleteBlobs(expiredBlobs);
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
      if (timer !== undefined) clearInterval(timer);
    },
  });
}
