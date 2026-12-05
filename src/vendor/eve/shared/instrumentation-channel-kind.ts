// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/shared/instrumentation-channel-kind.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import type { InstrumentationChannelKind } from "./instrumentation-channel.js";

const FRAMEWORK_CHANNEL_KINDS: ReadonlySet<string> = new Set(["http", "schedule", "subagent"]);

export function isInstrumentationChannelKind(kind: string): kind is InstrumentationChannelKind {
  return kind.startsWith("channel:") || FRAMEWORK_CHANNEL_KINDS.has(kind);
}

export function normalizeInstrumentationChannelKind(
  rawKind: string | undefined,
): InstrumentationChannelKind {
  return rawKind !== undefined && isInstrumentationChannelKind(rawKind) ? rawKind : "unknown";
}
