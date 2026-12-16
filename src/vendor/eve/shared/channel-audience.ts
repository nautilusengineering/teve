// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/shared/channel-audience.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export const CHANNEL_AUDIENCES = ["public", "private", "unknown"] as const;

/** Who can observe the conversation on its originating channel. */
export type ChannelAudience = (typeof CHANNEL_AUDIENCES)[number];

export function normalizeChannelAudience(value: unknown): ChannelAudience {
  return typeof value === "string" && CHANNEL_AUDIENCES.includes(value as ChannelAudience)
    ? (value as ChannelAudience)
    : "unknown";
}
