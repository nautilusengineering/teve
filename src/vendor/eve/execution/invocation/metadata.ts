// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/execution/invocation/metadata.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { principalIdentity } from "../../shared/principal-identity.js";
import type { ExternalInvocation, SessionAuthContext } from "../../shared/session-types.js";
import { sha256Hex } from "../../shared/sha256.js";

export const INVOCATION_TOKEN_ATTRIBUTE = "$eve.invocation_token";
export const INVOCATION_OWNER_ATTRIBUTE = "$eve.invocation_owner";

export function invocationOwnerKey(auth: SessionAuthContext | null): string {
  const identity = auth === null ? ["anonymous"] : principalIdentity(auth);
  return sha256Hex(JSON.stringify(identity));
}

export function buildInvocationAttributes(
  metadata: ExternalInvocation,
): Readonly<Record<string, string>> {
  return {
    [INVOCATION_OWNER_ATTRIBUTE]: metadata.ownerKey,
    [INVOCATION_TOKEN_ATTRIBUTE]: metadata.continuationToken,
  };
}
