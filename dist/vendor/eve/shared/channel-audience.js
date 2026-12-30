// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/shared/channel-audience.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export const CHANNEL_AUDIENCES = ["public", "private", "unknown"];
export function normalizeChannelAudience(value) {
    return typeof value === "string" && CHANNEL_AUDIENCES.includes(value)
        ? value
        : "unknown";
}
