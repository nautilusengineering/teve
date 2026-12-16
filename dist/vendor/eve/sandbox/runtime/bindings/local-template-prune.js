// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/sandbox/runtime/bindings/local-template-prune.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export function selectStaleTemplateEntries(entries, input) {
    const sorted = [...entries].sort((left, right) => right.mtimeMs - left.mtimeMs);
    return sorted.filter((entry, index) => index >= input.retainCount && input.now - entry.mtimeMs > input.recentWindowMs);
}
export const LOCAL_SANDBOX_TEMPLATE_RECENT_WINDOW_MS = 15 * 60 * 1000;
export const LOCAL_SANDBOX_TEMPLATE_RETAIN_COUNT = 5;
