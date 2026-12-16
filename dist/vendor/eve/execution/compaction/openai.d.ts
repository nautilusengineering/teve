import type { ModelMessage } from "ai";
import type { NativeCompactionProfile } from "../model-port/model-profile.js";
export declare function supportsOpenAICompaction(model: {
    readonly provider: string;
    readonly modelId: string;
}): boolean;
export declare function withoutOpenAICompaction<Message extends ModelMessage>(messages: readonly Message[]): Message[];
export declare function openaiUnreadableWarning(messages: readonly ModelMessage[], model: {
    readonly provider: string;
    readonly modelId: string;
}): string | undefined;
export declare const openaiNativeCompaction: NativeCompactionProfile;
