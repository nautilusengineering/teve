import type { Principal } from "../protocol/session-events/envelope.js";
import type { InteractionOpenedData, InteractionOutcome, InteractionRequest, InteractionSettledData } from "../protocol/session-events/families/interaction.js";
import type { ResponseSettledData } from "../protocol/session-events/families/response.js";
import type { SessionView } from "../protocol/session-projection/tables.js";
import { type Interaction } from "../protocol/session-projection/ui-selectors.js";
import type { Answer } from "../shared/input.js";
export { interaction, signInEnding, type Interaction, } from "../protocol/session-projection/ui-selectors.js";
export interface RequestBatch {
    readonly requests: readonly Interaction[];
    readonly turnId: string;
    readonly taskId?: string;
    readonly callId?: string;
}
/** How a request ended, with the answer that decided it and who gave it. */
export interface RequestSettlement {
    readonly interactionId: string;
    readonly kind: InteractionRequest["kind"];
    readonly outcome: InteractionOutcome;
    readonly reason?: string;
    readonly answer?: Answer;
    /** Who gave the deciding answer, through its delivery. */
    readonly responder?: Principal;
}
export interface RefusedAnswer {
    readonly interactionId: string;
    readonly outcome: "refused" | "failed";
    readonly reason?: string;
    readonly responder?: Principal;
}
export declare function requestBatchOf(view: SessionView, data: InteractionOpenedData): RequestBatch | undefined;
export declare function requestSettlementOf(view: SessionView, data: InteractionSettledData): RequestSettlement | undefined;
export declare function refusedAnswerOf(view: SessionView, data: ResponseSettledData): RefusedAnswer | undefined;
export declare function optionStyle(option: {
    readonly style?: string;
}): "primary" | "danger" | "default" | undefined;
