import type { Duration } from "@temporalio/common";
import type { SessionAuthContext } from "../channels/shims/channel.js";
import type { ToolSession } from "../define.js";
export type ApprovalToolInput<T> = T extends object ? Readonly<T> : T;
export interface ApprovalPromptContext<T = Record<string, unknown>> {
    readonly callId: string;
    readonly input: T;
    readonly toolName: string;
}
export type ApprovalPrompt<T = Record<string, unknown>> = (ctx: ApprovalPromptContext<T>) => string;
export interface ConnectionToolAnnotations {
    readonly title?: string;
    readonly readOnlyHint?: boolean;
    readonly destructiveHint?: boolean;
    readonly idempotentHint?: boolean;
    readonly openWorldHint?: boolean;
    readonly [key: string]: unknown;
}
export interface ApprovalContext<T = Record<string, unknown>> {
    readonly session: ToolSession;
    readonly abortSignal: AbortSignal;
    readonly callId: string;
    readonly toolName: string;
    readonly toolInput?: ApprovalToolInput<T>;
    readonly toolAnnotations?: ConnectionToolAnnotations;
}
export type ApprovalStatus = undefined | boolean | "not-applicable" | "approved" | "denied" | "user-approval" | {
    readonly type: "not-applicable" | "user-approval";
    readonly reason?: never;
} | {
    readonly type: "approved" | "denied";
    readonly reason?: string;
};
export type ApprovalPolicy<T = Record<string, unknown>> = (ctx: ApprovalContext<T>) => ApprovalStatus | Promise<ApprovalStatus>;
export interface ApprovalRequest<T = Record<string, unknown>> {
    readonly callId: string;
    readonly interactionId: string;
    readonly principal: SessionAuthContext | null;
    readonly toolName: string;
    readonly toolInput?: ApprovalToolInput<T>;
}
export interface ApprovalResponse {
    readonly decision: "approve" | "deny";
    readonly principal: SessionAuthContext;
}
export interface ApprovalResponseSession {
    readonly id: string;
    readonly initiator: SessionAuthContext | null;
    readonly turn: ToolSession["turn"];
}
export interface ApprovalResponseContext<T = Record<string, unknown>> {
    readonly request: ApprovalRequest<T>;
    readonly response: ApprovalResponse;
    readonly session: ApprovalResponseSession;
}
export type ApprovalResponseDecision = {
    readonly status: "allowed";
} | {
    readonly status: "rejected";
    readonly reason: string;
};
export type ApprovalResponsePolicy<T = Record<string, unknown>> = (ctx: ApprovalResponseContext<T>) => ApprovalResponseDecision | Promise<ApprovalResponseDecision>;
export interface ApprovalConfiguration<T = Record<string, unknown>> {
    readonly prompt?: ApprovalPrompt<T>;
    readonly request: ApprovalPolicy<T>;
    readonly response?: ApprovalResponsePolicy<T>;
    readonly timeout?: Duration | null;
}
export type Approval<T = Record<string, unknown>> = ApprovalPolicy<T> | ApprovalConfiguration<T>;
