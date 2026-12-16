import type { ChannelResolveSession } from "../../../../channels/shims/channel.js";
import type { AttachSessionFn } from "../../../../channels/shims/channel.js";
import type { SessionAuthContext } from "../../../../channels/shims/channel.js";
import type { RouteSessionCreator } from "../../../../channels/shims/channel.js";
import { type UploadPolicy } from "../../channel/upload-policy.js";
import type { MessageContent } from "../../shared/message-content.js";
import { type CancelTaskRequest, type GetTaskRequest, type ListTasksRequest, type ListTasksResponse, type Message, type SendMessageRequest, type StreamResponse, type SubscribeToTaskRequest, type Task } from "./protocol.js";
import { type A2aFailure } from "./task-projection.js";
export interface A2aExecutionOptions {
    readonly createSession: RouteSessionCreator;
    readonly attachSession: AttachSessionFn;
    readonly resolveSession: ChannelResolveSession;
    readonly request: Request;
    readonly maxBlockingMs: number;
    readonly uploadPolicy: UploadPolicy;
    readonly toolActivity: boolean;
    readonly failureText?: (failure: A2aFailure) => string;
}
export interface A2aCallContext {
    readonly auth: SessionAuthContext | null;
    readonly signal: AbortSignal;
}
export declare class A2aTaskExecution {
    #private;
    constructor(options: A2aExecutionOptions);
    sendMessage(request: SendMessageRequest, call: A2aCallContext): Promise<Task>;
    streamMessage(request: SendMessageRequest, call: A2aCallContext): Promise<AsyncIterable<StreamResponse>>;
    subscribe(request: SubscribeToTaskRequest, call: A2aCallContext): Promise<AsyncIterable<StreamResponse>>;
    getTask(request: GetTaskRequest, call: A2aCallContext): Promise<Task>;
    cancelTask(request: CancelTaskRequest, call: A2aCallContext): Promise<Task>;
    listTasks(request: ListTasksRequest, call: A2aCallContext): Promise<ListTasksResponse>;
}
export declare function toMessageContent(message: Message): MessageContent;
