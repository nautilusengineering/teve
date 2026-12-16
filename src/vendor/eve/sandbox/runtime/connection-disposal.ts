// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/sandbox/runtime/connection-disposal.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import type { SandboxConnection } from "../provider.js";

export interface SandboxConnectionPooling<
  Connection extends SandboxConnection = SandboxConnection<object>,
> {
  readonly isReusable?: () => boolean;
  readonly reopen: () => Connection;
}

const disposals = new WeakMap<SandboxConnection, () => Promise<void>>();
const poolings = new WeakMap<SandboxConnection, SandboxConnectionPooling>();

export function withSandboxConnectionDisposal<Connection extends SandboxConnection>(
  connection: Connection,
  dispose: () => Promise<void>,
  pooling?: SandboxConnectionPooling<Connection>,
): Connection {
  let pending: Promise<void> | undefined;
  disposals.set(connection, () => (pending ??= dispose()));
  if (pooling !== undefined) {
    poolings.set(connection, pooling as SandboxConnectionPooling);
  }
  return connection;
}

export function sandboxConnectionDisposal(
  connection: SandboxConnection,
): (() => Promise<void>) | undefined {
  return disposals.get(connection);
}

export function sandboxConnectionPooling(
  connection: SandboxConnection,
): SandboxConnectionPooling | undefined {
  return poolings.get(connection);
}
