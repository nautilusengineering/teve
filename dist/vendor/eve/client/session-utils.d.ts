import type { SessionEvent } from "../protocol/session-event.js";
import { type RequestStatus } from "../protocol/session-projection/request-status.js";
import type { DeliveryOutcome } from "../protocol/session-events/families/delivery.js";
import type { ErrorInfo } from "../protocol/session-events/envelope.js";
import { type Interaction } from "../protocol/session-projection/ui-selectors.js";
interface TurnEventSummary {
    readonly boundary: SessionEvent | undefined;
    readonly failure: ErrorInfo | undefined;
    readonly interactions: readonly Interaction[];
    readonly message: string | undefined;
    readonly result: unknown;
    readonly status: RequestStatus | "working";
    readonly outcome: DeliveryOutcome | undefined;
    readonly sessionEnded: boolean;
}
export declare function summarizeTurnEvents(events: readonly SessionEvent[], deliveryId?: string): TurnEventSummary;
export declare function turnSummary(deliveryId?: string): {
    observe(event: SessionEvent): void;
    result(): TurnEventSummary;
};
export declare function failureOf(event: SessionEvent): ErrorInfo | undefined;
export declare function collectTurnEvents(stream: AsyncIterable<SessionEvent>, deliveryId?: string): Promise<readonly SessionEvent[]>;
/**
 * True when a read that follows no delivery ends at `event`: the turn settled, the session
 * ended, or the turn paused on a person, who must act before it goes on.
 */
export declare function endsTurn(event: SessionEvent): boolean;
export declare class ResponseSegment {
    #private;
    constructor(options?: {
        readonly deliveryId?: string;
    });
    get interactions(): readonly Interaction[];
    get boundary(): SessionEvent | undefined;
    observe(event: SessionEvent): boolean;
}
export {};
