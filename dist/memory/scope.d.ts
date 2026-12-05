import type { MemoryScopeContext } from "../memory.js";
/**
 * A memory scope that gives each signed-in caller separate memory. It turns memory off for
 * anonymous and runtime callers, and returns one shared `local-dev` scope in local development.
 */
export declare function byPrincipal(context: MemoryScopeContext): string | null;
