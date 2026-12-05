// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/internal/a2a/protocol.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { z } from "zod";
export const A2A_PROTOCOL_VERSION = "1.0";
export const A2A_ABSENT_VERSION = "0.3";
export const A2A_JSON_RPC_ERRORS = {
    parseError: -32700,
    invalidRequest: -32600,
    methodNotFound: -32601,
    invalidParams: -32602,
    internalError: -32603,
    taskNotFound: -32001,
    taskNotCancelable: -32002,
    pushNotificationNotSupported: -32003,
    unsupportedOperation: -32004,
    contentTypeNotSupported: -32005,
    invalidAgentResponse: -32006,
    extendedAgentCardNotConfigured: -32007,
    extensionSupportRequired: -32008,
    versionNotSupported: -32009,
};
const A2A_ERROR_REASONS = {
    [A2A_JSON_RPC_ERRORS.taskNotFound]: "TASK_NOT_FOUND",
    [A2A_JSON_RPC_ERRORS.taskNotCancelable]: "TASK_NOT_CANCELABLE",
    [A2A_JSON_RPC_ERRORS.pushNotificationNotSupported]: "PUSH_NOTIFICATION_NOT_SUPPORTED",
    [A2A_JSON_RPC_ERRORS.unsupportedOperation]: "UNSUPPORTED_OPERATION",
    [A2A_JSON_RPC_ERRORS.contentTypeNotSupported]: "CONTENT_TYPE_NOT_SUPPORTED",
    [A2A_JSON_RPC_ERRORS.invalidAgentResponse]: "INVALID_AGENT_RESPONSE",
    [A2A_JSON_RPC_ERRORS.extendedAgentCardNotConfigured]: "EXTENDED_AGENT_CARD_NOT_CONFIGURED",
    [A2A_JSON_RPC_ERRORS.extensionSupportRequired]: "EXTENSION_SUPPORT_REQUIRED",
    [A2A_JSON_RPC_ERRORS.versionNotSupported]: "VERSION_NOT_SUPPORTED",
};
export class A2aError extends Error {
    code;
    #options;
    constructor(code, message, options = {}) {
        super(message);
        this.name = "A2aError";
        this.code = code;
        this.#options = options;
    }
    get data() {
        const reason = A2A_ERROR_REASONS[this.code];
        const info = reason === undefined
            ? []
            : [
                {
                    "@type": "type.googleapis.com/google.rpc.ErrorInfo",
                    domain: "a2a-protocol.org",
                    reason,
                    ...(this.#options.metadata !== undefined && { metadata: this.#options.metadata }),
                },
            ];
        const data = [...info, ...(this.#options.details ?? [])];
        return data.length === 0 ? undefined : data;
    }
    static taskNotFound() {
        return new A2aError(A2A_JSON_RPC_ERRORS.taskNotFound, "Task not found.");
    }
}
const TERMINAL_STATES = new Set([
    "TASK_STATE_COMPLETED",
    "TASK_STATE_FAILED",
    "TASK_STATE_CANCELED",
    "TASK_STATE_REJECTED",
]);
export function isTerminalState(state) {
    return TERMINAL_STATES.has(state);
}
export function isSettledForBlocking(state) {
    return (isTerminalState(state) ||
        state === "TASK_STATE_INPUT_REQUIRED" ||
        state === "TASK_STATE_AUTH_REQUIRED");
}
const MAX_ID_CHARS = 256;
const MAX_TASK_ID_CHARS = 2048;
const MAX_PARTS = 64;
const metadataSchema = z.record(z.string(), z.json());
const int32 = z.preprocess((value) => (typeof value === "string" && /^-?\d+$/u.test(value) ? Number(value) : value), z.number().int());
export const partSchema = z
    .object({
    text: z.string().optional(),
    raw: z.base64().optional(),
    url: z.url({ protocol: /^https?$/u }).optional(),
    data: z.json().optional(),
    metadata: metadataSchema.optional(),
    filename: z.string().max(MAX_ID_CHARS).optional(),
    mediaType: z.string().max(MAX_ID_CHARS).optional(),
})
    .refine((part) => [part.text, part.raw, part.url, part.data].filter((value) => value !== undefined).length ===
    1, { message: "A part must set exactly one of text, raw, url, or data." });
export const messageSchema = z.object({
    messageId: z.string().min(1).max(MAX_ID_CHARS),
    contextId: z.string().min(1).max(MAX_ID_CHARS).optional(),
    taskId: z.string().min(1).max(MAX_TASK_ID_CHARS).optional(),
    role: z.enum(["ROLE_USER", "ROLE_AGENT", "ROLE_UNSPECIFIED"]).default("ROLE_UNSPECIFIED"),
    parts: z.array(partSchema).min(1).max(MAX_PARTS),
    metadata: metadataSchema.optional(),
    extensions: z.array(z.string()).optional(),
    referenceTaskIds: z.array(z.string().max(MAX_TASK_ID_CHARS)).optional(),
});
const tenantSchema = z.string().max(MAX_ID_CHARS).optional();
const historyLengthSchema = int32.pipe(z.number().nonnegative()).optional();
export const TASK_STATES = [
    "TASK_STATE_SUBMITTED",
    "TASK_STATE_WORKING",
    "TASK_STATE_COMPLETED",
    "TASK_STATE_FAILED",
    "TASK_STATE_CANCELED",
    "TASK_STATE_INPUT_REQUIRED",
    "TASK_STATE_REJECTED",
    "TASK_STATE_AUTH_REQUIRED",
];
export const sendMessageRequestSchema = z.object({
    tenant: tenantSchema,
    message: messageSchema,
    configuration: z
        .object({
        acceptedOutputModes: z.array(z.string()).optional(),
        taskPushNotificationConfig: z.unknown().optional(),
        historyLength: historyLengthSchema,
        returnImmediately: z.boolean().optional(),
    })
        .optional(),
    metadata: metadataSchema.optional(),
});
export const getTaskRequestSchema = z.object({
    tenant: tenantSchema,
    id: z.string().min(1).max(MAX_TASK_ID_CHARS),
    historyLength: historyLengthSchema,
});
export const cancelTaskRequestSchema = z.object({
    tenant: tenantSchema,
    id: z.string().min(1).max(MAX_TASK_ID_CHARS),
    metadata: metadataSchema.optional(),
});
export const listTasksRequestSchema = z.object({
    tenant: tenantSchema,
    contextId: z.string().min(1).max(MAX_ID_CHARS).optional(),
    status: z.enum([...TASK_STATES, "TASK_STATE_UNSPECIFIED"]).optional(),
    pageSize: int32.pipe(z.number().min(1).max(100)).optional(),
    pageToken: z.string().max(1_024).optional(),
    historyLength: historyLengthSchema,
    statusTimestampAfter: z.iso.datetime().optional(),
    includeArtifacts: z.boolean().optional(),
});
export const subscribeToTaskRequestSchema = z.object({
    tenant: tenantSchema,
    id: z.string().min(1).max(MAX_TASK_ID_CHARS),
});
export const jsonRpcRequestSchema = z.object({
    jsonrpc: z.literal("2.0"),
    id: z.union([z.string(), z.number(), z.null()]).optional(),
    method: z.string().min(1),
    params: z.unknown().optional(),
});
export function a2aTimestamp(value) {
    if (value === undefined)
        return undefined;
    return (typeof value === "string" ? new Date(value) : value).toISOString();
}
