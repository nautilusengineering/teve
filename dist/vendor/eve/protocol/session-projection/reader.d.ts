import type { InteractionOutcome, InteractionRequest, SignInChallenge } from "../session-events/families/interaction.js";
import type { Answer } from "../session-events/families/response.js";
import type { JsonValue, Principal } from "../session-events/envelope.js";
import type { InteractionRow, SessionView } from "./tables.js";
export interface RunPlace {
    readonly turnId: string;
    readonly stepIndex: number;
}
export declare function runPlace(view: SessionView, runId: string | undefined): RunPlace | undefined;
export declare function partPlace(view: SessionView, row: {
    readonly runId?: string;
    readonly turnId?: string;
    readonly introducedAt?: number;
}): RunPlace | undefined;
export declare function turnStepAt(view: SessionView, turnId: string, position?: number): number;
export declare function callPlace(view: SessionView, callId: string): RunPlace | undefined;
export declare const SUPERSEDED_BY_MESSAGE = "superseded-by-message";
/** The call an interaction asks about. */
export interface AskedCall {
    readonly callId: string;
    readonly name: string;
    readonly input?: JsonValue;
}
export declare function askedCall(view: SessionView, row: InteractionRow): AskedCall | undefined;
type InteractionPlace = Pick<Interaction, "turnId" | "stepIndex" | "taskId">;
export declare function interactionPlace(view: SessionView, row: InteractionRow): InteractionPlace;
/** An interaction as a conversation reader shows it: what it asks, where, and how it stands. */
export interface Interaction {
    readonly interactionId: string;
    readonly turnId: string;
    readonly stepIndex: number;
    readonly taskId?: string;
    readonly request: Omit<InteractionRequest, "signIn"> & {
        readonly signIn?: Omit<SignInChallenge, "callbackUrl">;
    };
    readonly call?: AskedCall;
    readonly status: "open" | "settled";
    readonly outcome?: InteractionOutcome;
    readonly reason?: string;
    /** The deciding answer once settled; while open, the latest unsettled submitted answer. */
    readonly answer?: Answer;
}
export declare function interaction(view: SessionView, interactionId: string): Interaction | undefined;
export declare function decidingAnswer(row: InteractionRow): Answer | undefined;
export declare function responderOf(view: SessionView, responseId: string): Principal | undefined;
export declare function openRequests(view: SessionView | undefined): readonly InteractionRow[];
export declare function openSignIns(view: SessionView | undefined): readonly InteractionRow[];
/** How a sign-in's end reads to a person: connected, or why it didn't. */
export declare function signInEnding(outcome: InteractionOutcome): "connected" | "declined" | "failed" | "timed out" | "cancelled";
export declare function promptQueueHead(view: SessionView, answered?: (interactionId: string) => boolean): InteractionRow | undefined;
export {};
