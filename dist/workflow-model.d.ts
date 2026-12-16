import * as wf from "@temporalio/workflow";
import type { Model } from "./model-activity.js";
export interface CompletedEagerToolCall {
    readonly toolCallId: string;
    readonly toolName: string;
    readonly input: string;
}
export interface ActiveEagerModelStep {
    readonly stepId: string;
    onCompleted(completedCalls: readonly CompletedEagerToolCall[]): Promise<void> | void;
    onStreamError(error: unknown): Promise<{
        readonly retry: boolean;
        readonly note?: string;
    }>;
}
export interface ActivityModelOptions extends wf.ActivityOptions {
    /** The topic of the workflow's stream that takes the parts of a streamed call. */
    streamingTopic?: string;
    eagerStep?: () => ActiveEagerModelStep | undefined;
}
/** Models whose calls run in the `invokeModel` and `invokeModelStreaming` activities, with these options. */
export declare function activityModels({ streamingTopic, eagerStep, ...options }: ActivityModelOptions): {
    languageModel(modelId: string): Model;
};
