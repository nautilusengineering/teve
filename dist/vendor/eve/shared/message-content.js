// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/shared/message-content.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
/** The most text and file parts one message can carry. The eve channel rejects a longer message with `400`. */
export const MAX_MESSAGE_PARTS = 64;
