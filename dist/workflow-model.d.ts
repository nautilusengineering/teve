import * as wf from "@temporalio/workflow";
import type { ModelMessage, SystemModelMessage } from "ai";
import type { Model, ModelActivityResult, ModelCall } from "./model-activity.js";
import { type ModelAdjustment, type ModelRetryState } from "./model-retry.js";
import type { SessionAuthContext } from "./channels/shims/channel.js";
import { type TokenUsage } from "./session-budget.js";
export interface ActivityModelOptions extends wf.ActivityOptions {
    /** The topic of the workflow's stream that takes the parts of a streamed call. */
    streamingTopic?: string;
    allowEmptyStop?: boolean;
    recovery?: {
        get(modelId: string): ModelAdjustment | undefined;
        set(modelId: string, adjustment: ModelAdjustment): void;
    };
}
type RunModel = (options: ModelCall, topic?: string, retryState?: ModelRetryState, adjustment?: ModelAdjustment) => Promise<ModelActivityResult>;
type CompactStep = () => Promise<{
    instructions: string | SystemModelMessage | SystemModelMessage[];
    messages: ModelMessage[];
    providerOptions?: ModelCall["providerOptions"];
} | undefined>;
/** Models whose calls run in the `invokeModel` and `invokeModelStreaming` activities, with these options. */
export declare function activityModels({ streamingTopic, allowEmptyStop, recovery, ...options }: ActivityModelOptions, recordUsage?: (usage: TokenUsage) => void): {
    languageModel(modelId: string, compact?: CompactStep, onResult?: (result: ModelActivityResult) => void, onStreaming?: (active: boolean) => void, caller?: SessionAuthContext | null, credentialed?: RunModel): Model;
};
export {};
