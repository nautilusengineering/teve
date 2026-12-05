import type { MemoryScopeContext } from "../memory.js";
import { principalScope } from "../vendor/eve/shared/principal-scope.js";

/**
 * A memory scope that gives each signed-in caller separate memory. It turns memory off for
 * anonymous and runtime callers, and returns one shared `local-dev` scope in local development.
 */
export function byPrincipal(context: MemoryScopeContext): string | null {
  return principalScope({ current: context.session.auth.current, initiator: null });
}
