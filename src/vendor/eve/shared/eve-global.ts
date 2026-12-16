// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/shared/eve-global.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export function eveGlobal<T>(key: `eve.${string}`, init: () => T): T {
  return ((globalThis as Record<symbol, T | undefined>)[Symbol.for(key)] ??= init());
}
