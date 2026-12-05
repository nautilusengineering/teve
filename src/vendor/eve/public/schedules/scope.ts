// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/public/schedules/scope.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import type { ScheduleScopeContext } from "./subscription.js";
import { principalScope } from "../../shared/principal-scope.js";

/**
 * The default dynamic schedule scope: each signed-in caller manages only their own schedules. It
 * denies anonymous and runtime callers, and uses one shared `local-dev` scope in local development.
 */
export function byPrincipal(context: ScheduleScopeContext): string | null {
  return principalScope(context.session.auth);
}
