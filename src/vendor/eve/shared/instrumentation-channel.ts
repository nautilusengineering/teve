// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/shared/instrumentation-channel.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
/** Stable authored channel identity, distinct from its storage adapter key. */
export type InstrumentationChannelKind =
  | `channel:${string}`
  | "http"
  | "schedule"
  | "subagent"
  | "unknown";

/** Base metadata for framework channel kinds. */
export type InstrumentationChannelMetadata = Readonly<Record<string, unknown>>;

/** Privacy-safe channel projection; metadata belongs to the channel. */
export interface InstrumentationChannelForKind<K extends InstrumentationChannelKind> {
  readonly kind: K;
  readonly continuationToken?: string;
  readonly metadata: InstrumentationChannelMetadata;
}

/** Channel shape received by instrumentation callbacks and dynamic resolvers. */
export type InstrumentationChannel = InstrumentationChannelForKind<InstrumentationChannelKind>;
