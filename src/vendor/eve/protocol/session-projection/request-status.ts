// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/protocol/session-projection/request-status.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import type { DeliveryOutcome } from "../session-events/families/delivery.js";
import type { TurnOutcome } from "../session-events/families/turn.js";
import type { SessionOutcome } from "../session-events/families/session.js";
/** A settled delivery's result, separate from whether its session can accept more input. */
export type RequestStatus = "awaiting-input" | "completed" | "failed" | "cancelled";

export function deliveryStatus(
  outcome: DeliveryOutcome | undefined,
  turn: TurnOutcome | undefined,
  session?: SessionOutcome,
): RequestStatus | "working" {
  switch (outcome) {
    case undefined:
      return session === "failed" ? "failed" : "working";
    case "awaiting-input":
      return "awaiting-input";
    case "failed":
    case "refused":
      return "failed";
    case "ignored":
    case "applied":
      return "completed";
    case "handled":
      return turn === "cancelled" ? "cancelled" : turn === "failed" ? "failed" : "completed";
    default:
      return "failed";
  }
}
