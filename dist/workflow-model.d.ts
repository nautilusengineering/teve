import * as wf from "@temporalio/workflow";
import type { SessionAuthContext } from "./channels/shims/channel.js";
import type { Model, ModelCall, ModelResult } from "./model-activity.js";
type RunModel = (options: ModelCall, topic?: string) => Promise<ModelResult>;
export interface ActivityModelOptions extends wf.ActivityOptions {
    /** The topic of the workflow's stream that takes the parts of a streamed call. */
    streamingTopic?: string;
}
/** Models whose calls run in the `invokeModel` and `invokeModelStreaming` activities, with these options. */
export declare function activityModels({ streamingTopic, ...options }: ActivityModelOptions): {
    languageModel(modelId: string, caller?: SessionAuthContext | null, run?: RunModel): Model;
};
export {};
