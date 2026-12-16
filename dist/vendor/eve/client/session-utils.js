import { deliveryStatus } from "../protocol/session-projection/request-status.js";
import { emptySessionView, foldReceivedEvent } from "../protocol/session-projection/fold.js";
import { openInteractions } from "../protocol/session-projection/selectors.js";
import { interaction } from "../protocol/session-projection/ui-selectors.js";
export function summarizeTurnEvents(events, deliveryId) {
    const summary = turnSummary(deliveryId);
    for (const event of events)
        summary.observe(event);
    return summary.result();
}
export function turnSummary(deliveryId) {
    const segment = new ResponseSegment({ deliveryId });
    let settlement;
    let consumedBy;
    let sessionEnded = false;
    const outcomes = new Map();
    const turnReplies = new Map();
    const turnResults = new Map();
    const turnFailures = new Map();
    let sessionFailure;
    const parts = new Map();
    let boundary;
    let failure;
    let message;
    let result;
    function observe(event) {
        if (event.type === "session.ended")
            sessionEnded = true;
        if (event.type === "delivery.consumed" && event.data.deliveryId === deliveryId)
            consumedBy = event.data.turnId;
        if (event.type === "delivery.settled" && event.data.deliveryId === deliveryId)
            settlement = event.data;
        if (event.type === "turn.settled")
            outcomes.set(event.data.turnId, event.data.outcome);
        if (segment.observe(event))
            boundary = segment.boundary;
        const failed = failureOf(event);
        failure = failed ?? failure;
        if (failed !== undefined) {
            if (event.type === "turn.settled")
                turnFailures.set(event.data.turnId, failed);
            if (event.type === "session.ended")
                sessionFailure = failed;
        }
        if (event.type === "content.completed") {
            parts.set(event.data.partId, { kind: event.data.kind, value: event.data.value });
            if (event.data.kind === "result") {
                result = event.data.value;
                if (event.scope?.turnId !== undefined)
                    turnResults.set(event.scope.turnId, result);
            }
        }
        if (event.type === "turn.settled") {
            const text = (event.data.reply ?? []).flatMap((partId) => {
                const part = parts.get(partId);
                return part?.kind === "text" && typeof part.value === "string" ? [part.value] : [];
            });
            message = text.length === 0 ? undefined : text.join("\n");
            turnReplies.set(event.data.turnId, message);
            for (const partId of event.data.reply ?? []) {
                const part = parts.get(partId);
                if (part?.kind === "result")
                    turnResults.set(event.data.turnId, part.value);
            }
        }
    }
    function summarize() {
        const turnId = settlement?.turnId ?? consumedBy;
        const status = deliveryId === undefined
            ? summarizeBoundaryStatus(boundary, failure)
            : deliveryStatus(settlement?.outcome, outcomes.get(turnId ?? ""), sessionFailure === undefined ? undefined : "failed");
        if (deliveryId !== undefined) {
            const conversational = settlement?.outcome === "handled" || settlement?.outcome === "awaiting-input";
            message = conversational && turnId !== undefined ? turnReplies.get(turnId) : undefined;
            result = conversational && turnId !== undefined ? turnResults.get(turnId) : undefined;
            failure =
                status === "failed" ? (turnFailures.get(turnId ?? "") ?? sessionFailure) : undefined;
            if (status === "failed" && failure === undefined) {
                failure = {
                    code: settlement?.outcome === "refused" ? "DELIVERY_REFUSED" : "DELIVERY_FAILED",
                    message: settlement?.reason ??
                        (settlement?.outcome === "refused"
                            ? "The delivery was refused."
                            : "The delivery failed."),
                };
            }
        }
        return {
            boundary,
            failure,
            interactions: segment.interactions,
            message,
            result,
            sessionEnded,
            status,
            outcome: settlement?.outcome,
        };
    }
    return { observe, result: summarize };
}
function summarizeBoundaryStatus(boundary, failure) {
    if (failure !== undefined)
        return "failed";
    if (boundary?.type === "turn.settled")
        return boundary.data.outcome;
    if (boundary?.type === "session.ended")
        return boundary.data.outcome;
    return boundary?.type === "turn.paused" ? "awaiting-input" : "working";
}
export function failureOf(event) {
    if (event.type === "turn.settled" && event.data.outcome === "failed") {
        return event.data.error ?? { code: "TURN_FAILED", message: "The turn failed." };
    }
    if (event.type === "session.ended" && event.data.outcome === "failed") {
        return event.data.error ?? { code: "SESSION_FAILED", message: "The session failed." };
    }
    return undefined;
}
export async function collectTurnEvents(stream, deliveryId) {
    const events = [];
    const segment = new ResponseSegment({ deliveryId });
    for await (const event of stream) {
        events.push(event);
        if (segment.observe(event))
            break;
    }
    return events;
}
/**
 * True when a read that follows no delivery ends at `event`: the turn settled, the session
 * ended, or the turn paused on a person, who must act before it goes on.
 */
export function endsTurn(event) {
    if (event.type === "turn.settled" || event.type === "session.ended")
        return true;
    return (event.type === "turn.paused" && event.data.awaiting.some((entry) => "interactionId" in entry));
}
export class ResponseSegment {
    #view = emptySessionView();
    #deliveryId;
    #boundary;
    constructor(options = {}) {
        this.#deliveryId = options.deliveryId;
    }
    get interactions() {
        return openInteractions(this.#view).flatMap((row) => interaction(this.#view, row.interactionId) ?? []);
    }
    get boundary() {
        return this.#boundary;
    }
    observe(event) {
        foldReceivedEvent(this.#view, event);
        const ends = this.#deliveryId === undefined
            ? endsTurn(event)
            : event.type === "session.ended" ||
                (event.type === "delivery.settled" && event.data.deliveryId === this.#deliveryId);
        if (ends)
            this.#boundary = event;
        const meta = "meta" in event ? event.meta : undefined;
        const endOfLine = meta !== null && typeof meta === "object" && "endOfLine" in meta ? meta.endOfLine : undefined;
        return this.#boundary !== undefined && endOfLine !== false;
    }
}
