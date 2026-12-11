import assert from "node:assert/strict";
import { readToolArtifact, storeToolArtifact, type ToolArtifactStore } from "./tool-artifacts.js";

export interface VerifyToolArtifactStoreOptions {
  concurrentWrites?: boolean;
}

export async function verifyToolArtifactStore(
  createStore: () => Promise<ToolArtifactStore & { close?: () => void | Promise<void> }> | (ToolArtifactStore & { close?: () => void | Promise<void> }),
  options: VerifyToolArtifactStoreOptions = {},
): Promise<void> {
  const store = await createStore();
  const signal = new AbortController().signal;
  const media = { kind: "media", mediaType: "image/png" } as const;
  const result = { kind: "result", mediaType: "application/json" } as const;
  const small = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
  const chunk = new Uint8Array(2 * 1024 * 1024).fill(7);
  const scopeA = JSON.stringify(["conformance", "default", "teve:agent:s1", "run-1"]);
  const scopeB = JSON.stringify(["conformance", "default", "teve:agent:s1", "run-2"]);
  const now = Date.now();
  const expiresAt = now + 60_000;

  try {
    const saved = await storeToolArtifact(store, scopeA, small, { ...media, filename: "a.png" }, expiresAt);
    const loaded = await readToolArtifact(store, scopeA, saved.handle);
    assert.ok(loaded !== undefined, "Expected stored artifact to be readable.");
    assert.deepEqual(loaded.descriptor, saved);
    assert.deepEqual(new Uint8Array(loaded.bytes), small);
    assert.equal(await readToolArtifact(store, scopeB, saved.handle), undefined, "Expected scope isolation.");

    const duplicate = await storeToolArtifact(store, scopeA, small, { ...media, filename: "a.png" }, expiresAt);
    assert.deepEqual(duplicate, saved, "Expected identical write to be idempotent.");

    if (options.concurrentWrites !== false) {
      const results = await Promise.allSettled(
        Array.from({ length: 14 }, (_, index) =>
          storeToolArtifact(store, scopeA, chunk, { ...media, filename: `c-${index}.png` }, expiresAt),
        ),
      );
      const fulfilled = results.filter((entry) => entry.status === "fulfilled");
      assert.equal(fulfilled.length, 11, "Expected 24 MiB media quota to admit 11 x 2 MiB alongside the initial file.");
      const idempotentAtLimit = await storeToolArtifact(store, scopeA, small, { ...media, filename: "a.png" }, expiresAt);
      assert.deepEqual(idempotentAtLimit, saved, "Expected identical write at quota limit to consume no additional quota.");
    } else {
      for (let index = 0; index < 11; index += 1) {
        await storeToolArtifact(store, scopeA, chunk, { ...media, filename: `s-${index}.png` }, expiresAt);
      }
      await assert.rejects(
        () => storeToolArtifact(store, scopeA, chunk, { ...media, filename: "overflow.png" }, expiresAt),
        "Expected media write over 24 MiB quota to be rejected.",
      );
    }

    const archived = await storeToolArtifact(store, scopeA, Buffer.from('{"ok":true}'), result, expiresAt);
    assert.ok((await readToolArtifact(store, scopeA, archived.handle)) !== undefined, "Expected result kind to use a separate quota.");

    const releaseScope = JSON.stringify(["conformance", "default", "teve:agent:release", "run-1"]);
    const shortExpiry = Date.now() + 80;
    const extendedExpiry = Date.now() + 60_000;
    const first = await storeToolArtifact(store, releaseScope, chunk, { ...media, filename: "first.png" }, shortExpiry);
    await store.releaseMedia(releaseScope, [first.handle], signal);
    await store.lease(releaseScope, extendedExpiry, "extend", signal);
    assert.ok((await readToolArtifact(store, releaseScope, first.handle)) !== undefined, "Expected released media to stay readable until its last expiry.");
    for (let index = 0; index < 12; index += 1) {
      await storeToolArtifact(store, releaseScope, chunk, { ...media, filename: `r-${index}.png` }, extendedExpiry);
    }
    await assert.rejects(
      () => storeToolArtifact(store, releaseScope, chunk, { ...media, filename: "first.png" }, extendedExpiry),
      "Expected re-writing released media to reserve quota again.",
    );
    await new Promise((resolve) => setTimeout(resolve, 110));
    assert.equal(
      await readToolArtifact(store, releaseScope, first.handle),
      undefined,
      "Expected released media to expire at its pre-release deadline even after scope lease extension.",
    );

    const fresh = await storeToolArtifact(store, scopeB, small, { ...media, filename: "b.png" }, expiresAt);
    await store.lease(scopeA, Date.now() + 60_000, "close", signal);
    await assert.rejects(
      () => storeToolArtifact(store, scopeA, small, { ...media, filename: "after-close.png" }, Date.now() + 60_000),
      "Expected writes to a closed lease to be rejected.",
    );
    await store.lease(scopeA, Date.now() - 1, "close", signal);
    await store.lease(scopeA, Date.now() + 60_000, "extend", signal);
    assert.equal(await readToolArtifact(store, scopeA, saved.handle), undefined, "Expected closed expired lease to stop returning artifacts.");
    assert.ok((await readToolArtifact(store, scopeB, fresh.handle)) !== undefined, "Expected unrelated scope to remain readable.");
  } finally {
    await store.close?.();
  }
}
