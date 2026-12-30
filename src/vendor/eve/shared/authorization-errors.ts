// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/shared/authorization-errors.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import type { SessionAuthContext } from "./session-types.js";
import type { ConnectionAuthorizationFailedError } from "./connection-errors.js";
import type {
  AuthorizationDefinition,
  ConnectionAuthorizationContext,
} from "./connection-types.js";

export interface ScopedAuthorization {
  readonly boundResponder?: SessionAuthContext;
  readonly instanceId?: string;
  readonly scope: string;
  readonly authorization: Readonly<AuthorizationDefinition>;
  readonly connection: ConnectionAuthorizationContext;
  readonly providerIdentity?: object;
}

export class ScopedAuthorizationRequiredError extends Error {
  readonly scoped: ScopedAuthorization;
  readonly justAuthorized: boolean;

  constructor(scoped: ScopedAuthorization, justAuthorized: boolean, cause?: unknown) {
    super("Authorization required.", { cause });
    this.name = "ScopedAuthorizationRequiredError";
    this.scoped = scoped;
    this.justAuthorized = justAuthorized;
  }
}

export function isScopedAuthorizationRequiredError(
  error: unknown,
): error is ScopedAuthorizationRequiredError {
  return error instanceof Error && error.name === "ScopedAuthorizationRequiredError";
}

/**
 * Type guard for {@link ConnectionAuthorizationFailedError}.
 *
 * Uses `err.name` rather than `instanceof` because user code and
 * framework internals can end up with different class identities
 * after bundling (dual-instance hazard in Nitro output).
 */
export function isConnectionAuthorizationFailedError(
  err: unknown,
): err is ConnectionAuthorizationFailedError {
  return err instanceof Error && err.name === "ConnectionAuthorizationFailedError";
}
