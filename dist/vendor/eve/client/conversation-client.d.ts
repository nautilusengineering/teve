import type { SessionStreamEvent } from "../protocol/session-event.js";
import type { ConversationState, FollowAgents } from "./conversation-state.js";
import { type LocalSubmission } from "./conversation.js";
import type { SendTurnPayload } from "./types.js";
import type { SessionView } from "../protocol/session-projection/tables.js";
import type { Answer } from "../shared/input.js";
import { SessionEventStream, type SessionEventStreamOptions } from "./session-event-stream.js";
import type { SessionStoreTransport } from "./session-store-transport.js";
export declare class ConversationClient {
    #private;
    constructor(onChange: () => void);
    get conversation(): ConversationState;
    get view(): SessionView;
    confirmSubmission(id: string, deliveryId: string): void;
    holdUnconfirmedMessages(hold: boolean): void;
    get streaming(): boolean;
    showSubmissions(submissions: readonly LocalSubmission[]): void;
    projectAnswers(answers: readonly Answer[] | undefined): {
        (): void;
        accept: (deliveryId: string) => void;
    } | undefined;
    replaceAnswers(retract: ReturnType<ConversationClient["projectAnswers"]>, input: SendTurnPayload): {
        (): void;
        accept: (deliveryId: string) => void;
    } | undefined;
    observe(event: SessionStreamEvent, options?: {
        reconcile?: (event: SessionStreamEvent) => void;
        onAccepted?: (event: SessionStreamEvent) => void;
        notify?: boolean;
    }): boolean;
    reconcileFollowing(): void;
    hydrate(event: SessionStreamEvent): boolean;
    follow(session: SessionStoreTransport, policy: FollowAgents): void;
    stream(session: SessionStoreTransport, options: SessionEventStreamOptions): SessionEventStream;
    advancePosition(position: number): void;
    discardUnacceptedAnswers(): void;
    closeStream(): void;
    stop(): void;
    reset(): void;
}
