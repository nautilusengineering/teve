import type { ConversationState } from "./conversation-state.js";
import type { SendTurnPayload } from "./types.js";
import type { MessageContent } from "../shared/message-content.js";
export declare function assertAnswerable(input: SendTurnPayload, conversation: ConversationState): void;
export declare function assertExclusiveTurnInput(input: SendTurnPayload): void;
export declare function summarizeMessage(message: MessageContent): string;
export declare function isAbortError(error: unknown): boolean;
