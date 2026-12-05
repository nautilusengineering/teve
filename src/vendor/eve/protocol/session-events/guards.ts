// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/protocol/session-events/guards.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { isTerminalType } from "./catalog.js";
import type { FactOf } from "./facts.js";

type TerminalFact = FactOf<
  | "session.ended"
  | "delivery.settled"
  | "turn.settled"
  | "model.settled"
  | "call.settled"
  | "task.ended"
  | "interaction.settled"
  | "response.settled"
  | "context.settled"
>;

/** True for a fact that ends its entity. */
export function isTerminal(fact: { readonly type: string }): fact is TerminalFact {
  return isTerminalType(fact.type);
}

/** True for a terminal fact that ended its entity normally. */
export function isCompleted(fact: { readonly type: string }): boolean {
  return isTerminal(fact) && "outcome" in fact.data && fact.data.outcome === "completed";
}
