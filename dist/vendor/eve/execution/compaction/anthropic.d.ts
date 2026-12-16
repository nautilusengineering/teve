import type { ModelMessage } from "ai";
import type { NativeCompactionProfile } from "../model-port/model-profile.js";
export declare function supportsAnthropicCompaction(model: {
    readonly provider: string;
    readonly modelId: string;
}): boolean;
export declare function holdsAnthropicCompaction(message: ModelMessage | undefined): boolean;
export declare function withoutAnthropicCompaction<Message extends ModelMessage>(messages: readonly Message[]): Message[];
export declare function anthropicUnreadableWarning(messages: readonly ModelMessage[], model: {
    readonly provider: string;
    readonly modelId: string;
}): string | undefined;
export declare const anthropicNativeCompaction: NativeCompactionProfile;
