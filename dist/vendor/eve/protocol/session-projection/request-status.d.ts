import type { DeliveryOutcome } from "../session-events/families/delivery.js";
import type { TurnOutcome } from "../session-events/families/turn.js";
import type { SessionOutcome } from "../session-events/families/session.js";
/** A settled delivery's result, separate from whether its session can accept more input. */
export type RequestStatus = "awaiting-input" | "completed" | "failed" | "cancelled";
export declare function deliveryStatus(outcome: DeliveryOutcome | undefined, turn: TurnOutcome | undefined, session?: SessionOutcome): RequestStatus | "working";
