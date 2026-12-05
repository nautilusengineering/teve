import type { RequestSettlement } from "./interaction-prompts.js";
import type { InteractionOption } from "../protocol/session-events/families/interaction.js";
type PromptOption = Pick<InteractionOption, "id" | "label">;
export declare function resolvedPromptAnswer(resolution: RequestSettlement, options?: readonly PromptOption[]): string | undefined;
export declare function resolvedPromptLabel(resolution: RequestSettlement, options?: readonly PromptOption[], by?: string): string;
export declare function responderName(names: Readonly<Record<string, string>> | undefined, resolution: RequestSettlement): string | undefined;
export declare function isAnswered(resolution: RequestSettlement): boolean;
export {};
