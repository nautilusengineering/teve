import type { ModelMessage } from "ai";
import type { NativeCompactionProfile } from "../model-port/model-profile.js";
import { type CompactionCallResult, type CompactionContext } from "../../shared/compaction-strategy.js";
export declare function stripAssistantParts<Message extends ModelMessage>(messages: readonly Message[], isRemoved: (part: Exclude<ModelMessage["content"], string>[number]) => boolean): Message[];
export declare function createNativeCompactionProfile(spec: {
    readonly assertReply: (ctx: CompactionContext, result: CompactionCallResult) => void;
    readonly gatewayOnlyError: (configured: readonly unknown[]) => string;
    readonly gatewayVendor: string;
    readonly isTrigger: NativeCompactionProfile["isTrigger"];
    readonly recordAt: (messages: readonly ModelMessage[]) => number;
    readonly triggerOptions: () => Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}): NativeCompactionProfile;
