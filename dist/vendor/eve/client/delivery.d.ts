import type { SessionStreamEvent } from "../protocol/session-event.js";
import type { Delivery, DeliveryReadOptions, DeliveryResult } from "../shared/delivery.js";
export type { Delivery } from "../shared/delivery.js";
/** @internal */
export interface ClientSendReceipt {
    readonly deliveryId?: string;
    readonly startedAt: number;
    readonly notReadyMs: number;
    readonly acceptedAt: number;
}
interface DeliveryInput {
    readonly inbox?: string;
    readonly createStream: (options?: DeliveryReadOptions) => AsyncIterable<SessionStreamEvent>;
    readonly deliveryId: string;
    /** @internal */
    readonly receipt?: ClientSendReceipt;
    readonly sessionId: string;
}
export declare class StreamDelivery<TOutput = unknown> implements Delivery<TOutput> {
    #private;
    readonly sessionId: string;
    readonly deliveryId: string;
    readonly inbox?: string;
    constructor(input: DeliveryInput);
    stream(options?: DeliveryReadOptions): AsyncGenerator<SessionStreamEvent>;
    result(options?: DeliveryReadOptions): Promise<DeliveryResult<TOutput>>;
}
/** @internal */
export declare function getDeliveryReceipt(delivery: Delivery): ClientSendReceipt | undefined;
