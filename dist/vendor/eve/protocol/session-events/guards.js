// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/protocol/session-events/guards.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { isTerminalType } from "./catalog.js";
/** True for a fact that ends its entity. */
export function isTerminal(fact) {
    return isTerminalType(fact.type);
}
/** True for a terminal fact that ended its entity normally. */
export function isCompleted(fact) {
    return isTerminal(fact) && "outcome" in fact.data && fact.data.outcome === "completed";
}
