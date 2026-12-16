// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/shared/eve-global.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export function eveGlobal(key, init) {
    return (globalThis[Symbol.for(key)] ??= init());
}
