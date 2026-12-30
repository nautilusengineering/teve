import type { LocalSubmission } from "./conversation.js";
import type { SendTurnPayload } from "./types.js";
import type { SessionView } from "../protocol/session-projection/tables.js";
export declare class OptimisticMessageSubmissions {
    #private;
    constructor(show: (submissions: readonly LocalSubmission[]) => void, optimistic: boolean);
    reset(): void;
    discardUnconfirmed(): void;
    submit(input: SendTurnPayload, turnId?: string): string | undefined;
    resubmit(id: string | undefined, input: SendTurnPayload): string | undefined;
    correlate(id: string | undefined, deliveryId: string): void;
    reconcile(view: SessionView): void;
    fail(error: Error, id: string | undefined): void;
    get awaitingReceipt(): boolean;
}
