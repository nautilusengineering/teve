import { z } from "zod";
import type { JsonValue } from "../../shared/json.js";
export declare const A2A_PROTOCOL_VERSION = "1.0";
export declare const A2A_ABSENT_VERSION = "0.3";
export declare const A2A_JSON_RPC_ERRORS: {
    readonly parseError: -32700;
    readonly invalidRequest: -32600;
    readonly methodNotFound: -32601;
    readonly invalidParams: -32602;
    readonly internalError: -32603;
    readonly taskNotFound: -32001;
    readonly taskNotCancelable: -32002;
    readonly pushNotificationNotSupported: -32003;
    readonly unsupportedOperation: -32004;
    readonly contentTypeNotSupported: -32005;
    readonly invalidAgentResponse: -32006;
    readonly extendedAgentCardNotConfigured: -32007;
    readonly extensionSupportRequired: -32008;
    readonly versionNotSupported: -32009;
};
export type A2aErrorDetail = {
    readonly "@type": string;
} & {
    readonly [key: string]: JsonValue;
};
export interface A2aErrorOptions {
    readonly metadata?: Readonly<Record<string, string>>;
    readonly details?: readonly A2aErrorDetail[];
}
export declare class A2aError extends Error {
    #private;
    readonly code: number;
    constructor(code: number, message: string, options?: A2aErrorOptions);
    get data(): readonly A2aErrorDetail[] | undefined;
    static taskNotFound(): A2aError;
}
export type TaskState = "TASK_STATE_SUBMITTED" | "TASK_STATE_WORKING" | "TASK_STATE_COMPLETED" | "TASK_STATE_FAILED" | "TASK_STATE_CANCELED" | "TASK_STATE_INPUT_REQUIRED" | "TASK_STATE_REJECTED" | "TASK_STATE_AUTH_REQUIRED";
export declare function isTerminalState(state: TaskState): boolean;
export declare function isSettledForBlocking(state: TaskState): boolean;
export declare const partSchema: z.ZodObject<{
    text: z.ZodOptional<z.ZodString>;
    raw: z.ZodOptional<z.ZodBase64>;
    url: z.ZodOptional<z.ZodURL>;
    data: z.ZodOptional<z.ZodJSONSchema>;
    metadata: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodJSONSchema>>;
    filename: z.ZodOptional<z.ZodString>;
    mediaType: z.ZodOptional<z.ZodString>;
}, z.core.$strip>;
export interface Part {
    readonly text?: string;
    readonly raw?: string;
    readonly url?: string;
    readonly data?: JsonValue;
    readonly metadata?: Readonly<Record<string, JsonValue>>;
    readonly filename?: string;
    readonly mediaType?: string;
}
export declare const messageSchema: z.ZodObject<{
    messageId: z.ZodString;
    contextId: z.ZodOptional<z.ZodString>;
    taskId: z.ZodOptional<z.ZodString>;
    role: z.ZodDefault<z.ZodEnum<{
        ROLE_AGENT: "ROLE_AGENT";
        ROLE_UNSPECIFIED: "ROLE_UNSPECIFIED";
        ROLE_USER: "ROLE_USER";
    }>>;
    parts: z.ZodArray<z.ZodObject<{
        text: z.ZodOptional<z.ZodString>;
        raw: z.ZodOptional<z.ZodBase64>;
        url: z.ZodOptional<z.ZodURL>;
        data: z.ZodOptional<z.ZodJSONSchema>;
        metadata: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodJSONSchema>>;
        filename: z.ZodOptional<z.ZodString>;
        mediaType: z.ZodOptional<z.ZodString>;
    }, z.core.$strip>>;
    metadata: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodJSONSchema>>;
    extensions: z.ZodOptional<z.ZodArray<z.ZodString>>;
    referenceTaskIds: z.ZodOptional<z.ZodArray<z.ZodString>>;
}, z.core.$strip>;
export type Message = Omit<z.infer<typeof messageSchema>, "parts"> & {
    readonly parts: readonly Part[];
};
export interface Artifact {
    readonly artifactId: string;
    readonly name?: string;
    readonly description?: string;
    readonly parts: readonly Part[];
    readonly metadata?: Record<string, JsonValue>;
    readonly extensions?: readonly string[];
}
export interface TaskStatus {
    readonly state: TaskState;
    readonly message?: Message;
    readonly timestamp?: string;
}
export interface Task {
    readonly id: string;
    readonly contextId: string;
    readonly status: TaskStatus;
    readonly artifacts?: readonly Artifact[];
    readonly history?: readonly Message[];
    readonly metadata?: Record<string, JsonValue>;
}
export interface ListTasksResponse {
    readonly tasks: readonly Task[];
    readonly nextPageToken: string;
    readonly pageSize: number;
    readonly totalSize: number;
}
export type StreamResponse = {
    readonly task: Task;
} | {
    readonly statusUpdate: {
        readonly taskId: string;
        readonly contextId: string;
        readonly status: TaskStatus;
    };
} | {
    readonly artifactUpdate: {
        readonly taskId: string;
        readonly contextId: string;
        readonly artifact: Artifact;
        readonly append?: boolean;
        readonly lastChunk?: boolean;
    };
};
export declare const TASK_STATES: readonly ["TASK_STATE_SUBMITTED", "TASK_STATE_WORKING", "TASK_STATE_COMPLETED", "TASK_STATE_FAILED", "TASK_STATE_CANCELED", "TASK_STATE_INPUT_REQUIRED", "TASK_STATE_REJECTED", "TASK_STATE_AUTH_REQUIRED"];
export declare const sendMessageRequestSchema: z.ZodObject<{
    tenant: z.ZodOptional<z.ZodString>;
    message: z.ZodObject<{
        messageId: z.ZodString;
        contextId: z.ZodOptional<z.ZodString>;
        taskId: z.ZodOptional<z.ZodString>;
        role: z.ZodDefault<z.ZodEnum<{
            ROLE_AGENT: "ROLE_AGENT";
            ROLE_UNSPECIFIED: "ROLE_UNSPECIFIED";
            ROLE_USER: "ROLE_USER";
        }>>;
        parts: z.ZodArray<z.ZodObject<{
            text: z.ZodOptional<z.ZodString>;
            raw: z.ZodOptional<z.ZodBase64>;
            url: z.ZodOptional<z.ZodURL>;
            data: z.ZodOptional<z.ZodJSONSchema>;
            metadata: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodJSONSchema>>;
            filename: z.ZodOptional<z.ZodString>;
            mediaType: z.ZodOptional<z.ZodString>;
        }, z.core.$strip>>;
        metadata: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodJSONSchema>>;
        extensions: z.ZodOptional<z.ZodArray<z.ZodString>>;
        referenceTaskIds: z.ZodOptional<z.ZodArray<z.ZodString>>;
    }, z.core.$strip>;
    configuration: z.ZodOptional<z.ZodObject<{
        acceptedOutputModes: z.ZodOptional<z.ZodArray<z.ZodString>>;
        taskPushNotificationConfig: z.ZodOptional<z.ZodUnknown>;
        historyLength: z.ZodOptional<z.ZodPipe<z.ZodPreprocess<z.ZodNumber, unknown>, z.ZodNumber>>;
        returnImmediately: z.ZodOptional<z.ZodBoolean>;
    }, z.core.$strip>>;
    metadata: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodJSONSchema>>;
}, z.core.$strip>;
export declare const getTaskRequestSchema: z.ZodObject<{
    tenant: z.ZodOptional<z.ZodString>;
    id: z.ZodString;
    historyLength: z.ZodOptional<z.ZodPipe<z.ZodPreprocess<z.ZodNumber, unknown>, z.ZodNumber>>;
}, z.core.$strip>;
export declare const cancelTaskRequestSchema: z.ZodObject<{
    tenant: z.ZodOptional<z.ZodString>;
    id: z.ZodString;
    metadata: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodJSONSchema>>;
}, z.core.$strip>;
export declare const listTasksRequestSchema: z.ZodObject<{
    tenant: z.ZodOptional<z.ZodString>;
    contextId: z.ZodOptional<z.ZodString>;
    status: z.ZodOptional<z.ZodEnum<{
        TASK_STATE_AUTH_REQUIRED: "TASK_STATE_AUTH_REQUIRED";
        TASK_STATE_CANCELED: "TASK_STATE_CANCELED";
        TASK_STATE_COMPLETED: "TASK_STATE_COMPLETED";
        TASK_STATE_FAILED: "TASK_STATE_FAILED";
        TASK_STATE_INPUT_REQUIRED: "TASK_STATE_INPUT_REQUIRED";
        TASK_STATE_REJECTED: "TASK_STATE_REJECTED";
        TASK_STATE_SUBMITTED: "TASK_STATE_SUBMITTED";
        TASK_STATE_UNSPECIFIED: "TASK_STATE_UNSPECIFIED";
        TASK_STATE_WORKING: "TASK_STATE_WORKING";
    }>>;
    pageSize: z.ZodOptional<z.ZodPipe<z.ZodPreprocess<z.ZodNumber, unknown>, z.ZodNumber>>;
    pageToken: z.ZodOptional<z.ZodString>;
    historyLength: z.ZodOptional<z.ZodPipe<z.ZodPreprocess<z.ZodNumber, unknown>, z.ZodNumber>>;
    statusTimestampAfter: z.ZodOptional<z.ZodISODateTime>;
    includeArtifacts: z.ZodOptional<z.ZodBoolean>;
}, z.core.$strip>;
export declare const subscribeToTaskRequestSchema: z.ZodObject<{
    tenant: z.ZodOptional<z.ZodString>;
    id: z.ZodString;
}, z.core.$strip>;
export type SendMessageRequest = z.infer<typeof sendMessageRequestSchema>;
export type SubscribeToTaskRequest = z.infer<typeof subscribeToTaskRequestSchema>;
export type GetTaskRequest = z.infer<typeof getTaskRequestSchema>;
export type CancelTaskRequest = z.infer<typeof cancelTaskRequestSchema>;
export type ListTasksRequest = z.infer<typeof listTasksRequestSchema>;
export declare const jsonRpcRequestSchema: z.ZodObject<{
    jsonrpc: z.ZodLiteral<"2.0">;
    id: z.ZodOptional<z.ZodUnion<readonly [z.ZodString, z.ZodNumber, z.ZodNull]>>;
    method: z.ZodString;
    params: z.ZodOptional<z.ZodUnknown>;
}, z.core.$strip>;
export type JsonRpcId = string | number | null;
export declare function a2aTimestamp(value: Date | string | undefined): string | undefined;
