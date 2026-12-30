import * as wf from "@temporalio/workflow";
import type { ModelMessage, SystemModelMessage } from "ai";
import type { Model, ModelCall } from "./model-activity.js";
export interface ActivityModelOptions extends wf.ActivityOptions {
    /** The topic of the workflow's stream that takes the parts of a streamed call. */
    streamingTopic?: string;
    allowEmptyStop?: boolean;
}
type CompactStep = () => Promise<{
    instructions: string | SystemModelMessage | SystemModelMessage[];
    messages: ModelMessage[];
    providerOptions?: ModelCall["providerOptions"];
} | undefined>;
/** Models whose calls run in the `invokeModel` and `invokeModelStreaming` activities, with these options. */
export declare function activityModels({ streamingTopic, allowEmptyStop, ...options }: ActivityModelOptions): {
    languageModel(modelId: string, compact?: CompactStep): Model;
};
export {};
