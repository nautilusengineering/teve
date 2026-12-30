import type { RunToolInput } from "../activities.js";
import type { Approval, ApprovalContext, ApprovalPolicy, ApprovalStatus } from "./definition.js";
export declare const APPROVAL_INPUT_BYTES: number;
export type ApprovalMemory = Record<string, "accepted" | "declined">;
export type ApprovalDecision = {
    status: "not-applicable" | "approved" | "denied" | "user-approval";
    reason?: string;
    prompt?: string;
    customResponse?: true;
    callerOnly?: true;
    remember?: string;
    timeoutMs?: number | null;
};
export declare function approvalMemoryKey(call: Pick<RunToolInput, "tool" | "offering" | "deferredSource" | "connectionOperation" | "clientDeclaration" | "clientTool" | "programAgent">): string;
export declare function rememberOnce(context: ApprovalContext<unknown>): ApprovalStatus;
export declare function markSteered(context: ApprovalContext<unknown>): void;
export declare function parsePositiveDuration(value: unknown, label: string, orNull?: boolean): number;
export declare function parseApprovalTimeout(value: unknown, label: string): number | null | undefined;
export declare function checkApprovalDefinition(value: unknown, file: string, agent?: boolean): void;
export declare function evaluateApproval(agent: ApprovalPolicy<unknown> | readonly ApprovalPolicy<unknown>[] | undefined, own: Approval<any> | undefined, context: ApprovalContext<unknown>, options?: {
    memory?: ApprovalMemory;
    memoryKey?: string;
    pending?: readonly string[];
    recheck?: boolean;
    agentDenyOnly?: boolean;
}): Promise<ApprovalDecision>;
export interface ApprovalClearance {
    fingerprint: string;
    responder?: import("../channels/shims/channel.js").SessionAuthContext;
}
export interface EvaluatedApproval extends ApprovalDecision {
    startLabel?: string;
    fingerprint: string;
    input: import("ai").JSONValue;
}
