// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/shared/principal-identity.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import type { SessionAuthContext } from "./session-types.js";

export function principalIdentity(auth: SessionAuthContext): readonly string[] {
  return [
    auth.authenticator,
    auth.issuer ?? "",
    auth.principalType,
    auth.principalId,
    auth.subject ?? "",
  ];
}

export function isAnonymousPrincipal(auth: SessionAuthContext): boolean {
  return auth.principalType === "anonymous";
}

export const ANONYMOUS_SESSION_AUTH_CONTEXT: SessionAuthContext = {
  attributes: {},
  authenticator: "none",
  principalId: "anonymous",
  principalType: "anonymous",
};
