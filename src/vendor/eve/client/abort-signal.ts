// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/client/abort-signal.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal === undefined) return;

  const nativeThrowIfAborted = (signal as { readonly throwIfAborted?: unknown }).throwIfAborted;
  if (typeof nativeThrowIfAborted === "function") {
    nativeThrowIfAborted.call(signal);
    return;
  }

  if (!signal.aborted) return;
  if (signal.reason !== undefined) throw signal.reason;

  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  throw error;
}
