// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/channel/auth/result.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import type { SessionAuthContext } from "../../../../channels/shims/channel.js";

type IdentityKey = keyof SessionAuthContext;

const IDENTITY_KEYS = Object.keys({
  attributes: true,
  authenticator: true,
  issuer: true,
  principalId: true,
  principalType: true,
  subject: true,
} satisfies Record<IdentityKey, true>) as IdentityKey[];

export function sessionAuthFromResult(result: SessionAuthContext): SessionAuthContext {
  const identity: Partial<Record<IdentityKey, unknown>> = {};
  for (const key of IDENTITY_KEYS) {
    if (result[key] !== undefined) identity[key] = result[key];
  }
  return identity as SessionAuthContext;
}
