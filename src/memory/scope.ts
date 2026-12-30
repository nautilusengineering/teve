import type { MemoryScopeContext } from "../memory.js";
import { principalScope } from "../vendor/eve/context/principal-scope.js";

/**
 * A memory scope that gives each signed-in caller separate memory. It turns memory off for
 * anonymous and runtime callers, and returns one shared `local-dev` scope in local development.
 *
 * The scope is the caller's `principalType`, `authenticator`, `issuer`, and `principalId`. It ignores
 * `attributes`, so two tenants that reuse a `principalId` under one authenticator and issuer share memory.
 */
export function byPrincipal(context: MemoryScopeContext): string | null {
  return principalScope({ current: context.session.auth.current, initiator: null });
}
