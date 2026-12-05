import { turnSummary } from "./session-utils.js";
import { throwIfAborted } from "./abort-signal.js";
const sendReceipts = new WeakMap();
export class StreamDelivery {
    sessionId;
    deliveryId;
    inbox;
    #createStream;
    #result;
    constructor(input) {
        this.sessionId = input.sessionId;
        this.inbox = input.inbox;
        this.deliveryId = input.deliveryId;
        if (input.receipt !== undefined)
            sendReceipts.set(this, input.receipt);
        this.#createStream = input.createStream;
    }
    async *stream(options) {
        throwIfAborted(options?.signal);
        for await (const event of this.#createStream(options)) {
            throwIfAborted(options?.signal);
            yield event;
        }
        throwIfAborted(options?.signal);
    }
    async result(options) {
        throwIfAborted(options?.signal);
        if (this.#result !== undefined)
            return this.#result;
        const accumulator = turnSummary(this.deliveryId);
        for await (const event of this.stream(options))
            accumulator.observe(event);
        const summary = accumulator.result();
        if (summary.status === "working" || summary.outcome === undefined) {
            throw new Error("The stream ended before the accepted delivery settled.");
        }
        const data = {
            data: summary.result,
            deliveryId: this.deliveryId,
            interactions: summary.interactions,
            outcome: summary.outcome,
            reply: summary.message,
            sessionEnded: summary.sessionEnded,
            sessionId: this.sessionId,
        };
        const result = summary.status === "failed"
            ? {
                ...data,
                status: "failed",
                error: summary.failure ?? { code: "DELIVERY_FAILED", message: "The delivery failed." },
            }
            : { ...data, status: summary.status };
        this.#result = result;
        return result;
    }
}
/** @internal */
export function getDeliveryReceipt(delivery) {
    return sendReceipts.get(delivery);
}
