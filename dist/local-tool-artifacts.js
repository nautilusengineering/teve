import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
/** Creates a single-host development store. Use a private directory on a local filesystem. */
export function localToolArtifactStore(directory) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(path.join(directory, "artifacts.sqlite"), { timeout: 1_000 });
    db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS leases (scope TEXT PRIMARY KEY, expires INTEGER NOT NULL, closed INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS artifacts (
      scope TEXT REFERENCES leases(scope) ON DELETE CASCADE,
      handle TEXT NOT NULL, kind TEXT NOT NULL, descriptor TEXT NOT NULL, bytes BLOB NOT NULL,
      released_expires INTEGER,
      PRIMARY KEY (scope, handle)
    );
  `);
    function addColumn(table, column, definition) {
        const hasColumn = () => db.prepare(`PRAGMA table_info(${table})`).all().some(({ name }) => name === column);
        if (hasColumn())
            return;
        db.exec("BEGIN IMMEDIATE");
        try {
            if (!hasColumn())
                db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
            db.exec("COMMIT");
        }
        catch (error) {
            db.exec("ROLLBACK");
            throw error;
        }
    }
    addColumn("leases", "closed", "INTEGER NOT NULL DEFAULT 0");
    addColumn("artifacts", "released_expires", "INTEGER");
    const sweep = () => {
        const now = Date.now();
        db.prepare("DELETE FROM leases WHERE expires <= ?").run(now);
        db.prepare("DELETE FROM artifacts WHERE released_expires <= ?").run(now);
    };
    const extend = db.prepare(`INSERT INTO leases (scope, expires) VALUES (?, ?)
    ON CONFLICT(scope) DO UPDATE SET expires = max(expires, excluded.expires) WHERE closed = 0`);
    const store = {
        async put(scope, { descriptor, bytes }, expiresAt, quota) {
            db.exec("BEGIN IMMEDIATE");
            try {
                sweep();
                if (extend.run(scope, expiresAt).changes === 0)
                    throw new Error("The session's artifact lease is closed.");
                const active = db.prepare("SELECT 1 FROM artifacts WHERE scope = ? AND handle = ? AND released_expires IS NULL")
                    .get(scope, descriptor.handle);
                if (active === undefined) {
                    const { count, size } = db.prepare(`SELECT count(*) AS count, coalesce(sum(length(bytes)), 0) AS size
            FROM artifacts WHERE scope = ? AND kind = ? AND released_expires IS NULL`).get(scope, descriptor.kind);
                    if (count >= quota.maxObjects || size + bytes.byteLength > quota.maxBytes)
                        throw new Error("The session reached its artifact quota.");
                    db.prepare(`INSERT INTO artifacts (scope, handle, kind, descriptor, bytes) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT (scope, handle) DO UPDATE SET released_expires = NULL`)
                        .run(scope, descriptor.handle, descriptor.kind, JSON.stringify(descriptor), bytes);
                }
                db.exec("COMMIT");
            }
            catch (error) {
                db.exec("ROLLBACK");
                throw error;
            }
        },
        async read(scope, handle) {
            const now = Date.now();
            const result = db.prepare(`SELECT descriptor, bytes FROM artifacts JOIN leases USING (scope)
        WHERE scope = ? AND handle = ? AND expires > ?
          AND (released_expires IS NULL OR released_expires > ?)`).get(scope, handle, now, now);
            return result === undefined ? undefined : { descriptor: JSON.parse(result.descriptor), bytes: result.bytes };
        },
        async releaseMedia(scope, handles, signal) {
            signal.throwIfAborted();
            db.prepare(`UPDATE artifacts SET released_expires = (SELECT expires FROM leases WHERE scope = ?)
        WHERE scope = ? AND kind = 'media' AND released_expires IS NULL
          AND handle IN (SELECT value FROM json_each(?))`).run(scope, scope, JSON.stringify(handles));
        },
        async lease(scope, expiresAt, operation, signal) {
            signal?.throwIfAborted();
            // Renewing must not resurrect expired bytes when the worker was offline.
            sweep();
            if (operation === "extend") {
                db.prepare("UPDATE leases SET expires = max(expires, ?) WHERE scope = ? AND closed = 0").run(expiresAt, scope);
            }
            else {
                db.prepare(`INSERT INTO leases (scope, expires, closed) VALUES (?, ?, 1)
          ON CONFLICT(scope) DO UPDATE SET expires = min(expires, excluded.expires), closed = 1`).run(scope, expiresAt);
            }
        },
    };
    const timer = setInterval(() => {
        try {
            sweep();
        }
        catch { /* The next sweep retries. Reads still enforce expiry. */ }
    }, 60_000).unref();
    return Object.assign(store, { close() { clearInterval(timer); db.close(); } });
}
