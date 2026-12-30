import type { AgentObservation, ConversationState } from "./conversation-state.js";
import type { SessionStreamEvent } from "../protocol/session-event.js";
import type { SessionPreviews, SessionView } from "../protocol/session-projection/tables.js";
import type { Answer } from "../shared/input.js";
export interface LocalSubmission {
    readonly id: string;
    readonly message: string;
    readonly turnId?: string;
    readonly error?: {
        readonly message: string;
    };
}
export declare class Conversation {
    #private;
    readonly view: SessionView;
    readonly previews: SessionPreviews;
    observe(event: SessionStreamEvent): boolean;
    advancePosition(position: number): void;
    discardUncommitted(): void;
    discardUnacceptedAnswers(): void;
    answer(answers: readonly Answer[]): {
        (): void;
        accept: (deliveryId: string) => void;
    };
    confirmSubmission(id: string, deliveryId: string): void;
    holdUnconfirmedMessages(hold: boolean): void;
    setSubmissions(submissions: readonly LocalSubmission[]): void;
    get submissions(): readonly LocalSubmission[];
    observeAgent(sessionId: string, observation: AgentObservation): void;
    get state(): ConversationState;
}
/** The conversation a complete read of a session's stream shows. */
export declare function conversationOf(events: Iterable<SessionStreamEvent>): ConversationState;
