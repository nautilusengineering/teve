import type { InteractionRequest } from "../protocol/session-events/families/interaction.js";
import type { Answer } from "../shared/input.js";
interface TextResolvable {
    readonly interactionId: string;
    readonly request: Pick<InteractionRequest, "allowFreeform" | "options">;
}
export declare function renderTextInteraction(request: Pick<InteractionRequest, "options" | "prompt">): string;
export declare function answerFromText(text: string, interaction: TextResolvable): Answer | undefined;
export {};
