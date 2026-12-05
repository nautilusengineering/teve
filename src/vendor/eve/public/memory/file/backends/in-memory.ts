// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/public/memory/file/backends/in-memory.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { randomUUID } from "node:crypto";

import {
  MemoryDocumentConflictError,
  type MemoryDocument,
  type MemoryDocumentBackend,
} from "../backend.js";

/**
 * Creates a process-local document backend for development and tests.
 * Contents disappear when the process or backend instance is replaced.
 */
export function inMemory(): MemoryDocumentBackend {
  const store = new Map<string, MemoryDocument>();
  const instanceId = randomUUID();
  let revision = 0;

  return {
    async read({ key, signal }) {
      signal.throwIfAborted();
      const document = store.get(key);
      return document === undefined ? null : { ...document };
    },
    async write({ content, expectedVersion, key, signal }) {
      signal.throwIfAborted();
      const current = store.get(key);
      if ((current?.version ?? null) !== expectedVersion) {
        throw new MemoryDocumentConflictError(key);
      }
      const document = { content, version: `mem_${instanceId}_${++revision}` };
      store.set(key, document);
      return { ...document };
    },
  };
}
