import type { ScheduleScopeContext } from "./subscription.js";
/**
 * The default dynamic schedule scope: each signed-in caller manages only their own schedules. It
 * denies anonymous and runtime callers, and uses one shared `local-dev` scope in local development.
 */
export declare function byPrincipal(context: ScheduleScopeContext): string | null;
