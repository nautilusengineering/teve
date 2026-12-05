import { type RequestSettlement } from "../../../channel/interaction-prompts.js";
import type { Interaction } from "../../../channel/interaction-prompts.js";
export declare function renderInteractions(requests: readonly Interaction[], inputActionPrefix: string, resolved?: Readonly<Record<string, RequestSettlement>>, names?: Readonly<Record<string, string>>): {
    card: import("chat").CardElement;
    fallbackText: string;
};
export declare function renderRetiredInputRequest(label: string): {
    card: import("chat").CardElement;
    fallbackText: string;
};
export declare function decodeInputAction(actionId: string, prefix: string, value: string | undefined): {
    interactionId: string;
    optionId: string;
} | null;
