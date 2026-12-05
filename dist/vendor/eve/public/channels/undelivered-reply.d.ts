import type { ChannelDelivery } from "../../shared/channel-delivery.js";
import { type Logger } from "../../../../sandbox/shims/logging.js";
/** Channel state that remembers a final reply the user never saw. */
export interface UndeliveredReplyState {
    /**
     * Error id of a final reply that never reached the user. The next delivered
     * message tells the model the reply was not seen, then clears it.
     * @internal
     */
    undeliveredReplyErrorId?: string | null;
}
export interface UndeliveredReplySurface {
    readonly log: Logger;
    readonly name: string;
    readonly post: (notice: string) => Promise<unknown>;
    readonly state: UndeliveredReplyState;
}
export declare function reportUndeliveredReply(surface: UndeliveredReplySurface, turnId: string, error: unknown): Promise<void>;
export declare function withUndeliveredReplyNote<T extends ChannelDelivery<unknown>>(state: UndeliveredReplyState, payload: T, surfaceName: string): T;
