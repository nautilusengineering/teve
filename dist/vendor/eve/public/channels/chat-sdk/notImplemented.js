// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/public/channels/chat-sdk/notImplemented.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
/**
 * True when `error` signals a Chat SDK operation the active adapter does not
 * support. Matched by both `name` and `code` so optional capabilities such as
 * typing indicators and streaming edits can degrade gracefully instead of
 * failing the whole event handler.
 */
export function isNotImplemented(error) {
    return (error instanceof Error &&
        (error.name === "NotImplementedError" ||
            error.code === "NOT_IMPLEMENTED"));
}
