import type { Duration } from "@temporalio/common";
import { msToNumber } from "@temporalio/common/lib/time.js";
import type { RunToolInput } from "../activities.js";
import type { Approval, ApprovalContext, ApprovalPolicy, ApprovalStatus } from "./definition.js";

export const APPROVAL_INPUT_BYTES = 96 * 1024;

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

const precedence = { "not-applicable": 0, approved: 1, "user-approval": 2, denied: 3 } as const;

export function approvalMemoryKey(call: Pick<RunToolInput, "tool" | "offering" | "deferredSource" | "connectionOperation" | "clientDeclaration" | "clientTool" | "programAgent">): string {
  const name = call.programAgent?.target ?? call.tool;
  if (call.connectionOperation) return JSON.stringify(["connection", call.connectionOperation.version, name, "once"]);
  if (call.clientDeclaration !== undefined) return JSON.stringify(["declared-client", "message", name, "once"]);
  const source = call.programAgent === undefined ? call.deferredSource ?? call.offering?.source ?? name : `task:${name}`;
  const kind = call.clientTool ? "authored-client"
    : source.startsWith("builtin:") ? "builtin"
      : source.startsWith("connection:") ? "connection"
        : source.startsWith("task:") ? "subagent" : "authored";
  return JSON.stringify([kind, source, name, "once"]);
}

const evaluationKey = Symbol.for("teve.approval-evaluation");

interface Evaluation {
  memory: ApprovalMemory;
  memoryKey: string;
  pending: readonly string[];
  statuses: WeakMap<object, string>;
  steered: boolean;
}
type EvaluatedContext = ApprovalContext<unknown> & { [evaluationKey]?: Evaluation };

export function rememberOnce(context: ApprovalContext<unknown>): ApprovalStatus {
  const active = (context as EvaluatedContext)[evaluationKey];
  const key = active?.memoryKey ?? approvalMemoryKey({ tool: context.toolName });
  if (active?.memory[key] === "accepted" && !active.pending.includes(key)) return "approved";
  const status = Object.freeze({ type: "user-approval" } as const);
  active?.statuses.set(status, key);
  return status;
}

export function markSteered(context: ApprovalContext<unknown>): void {
  const active = (context as EvaluatedContext)[evaluationKey];
  if (active) active.steered = true;
}

function normalize(value: ApprovalStatus): ApprovalDecision {
  if (value === undefined || value === false) return { status: "not-applicable" };
  if (value === true) return { status: "user-approval" };
  const status = typeof value === "object" && value !== null ? value.type : value;
  if (typeof status !== "string" || !Object.hasOwn(precedence, status)) {
    throw new Error("Invalid approval status.");
  }
  const reason = typeof value === "object" && value !== null ? value.reason : undefined;
  if (reason !== undefined && typeof reason !== "string") throw new Error("Invalid approval reason.");
  return { status, ...(reason && { reason: reason.slice(0, 1024) }) };
}

export function parsePositiveDuration(value: unknown, label: string, orNull = false): number {
  let ms = Number.NaN;
  if (typeof value === "number" || typeof value === "string") {
    try {
      ms = msToNumber(value as Duration);
    } catch {
    }
  }
  if (!Number.isFinite(ms) || !(ms > 0)) {
    throw new Error(
      `${label} must be a positive duration (such as "48 hours")${orNull ? " or null for no expiry" : ""}; received ${JSON.stringify(value)}.`
    );
  }
  return ms;
}

export function parseApprovalTimeout(value: unknown, label: string): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return parsePositiveDuration(value, label, true);
}

export function checkApprovalDefinition(value: unknown, file: string, agent = false): void {
  if (value === undefined || typeof value === "function") return;
  if (!agent && value !== null && typeof value === "object" &&
    "request" in value && typeof value.request === "function" &&
    (!("prompt" in value) || value.prompt === undefined || typeof value.prompt === "function") &&
    (!("response" in value) || value.response === undefined || typeof value.response === "function")) {
    if ("timeout" in value) parseApprovalTimeout(value.timeout, `${file}: "approval.timeout"`);
    return;
  }
  throw new Error(`${file}: "approval" must be ${agent ? "a policy function" : "a policy function or a valid request configuration"}.`);
}

export async function evaluateApproval(
  agent: ApprovalPolicy<unknown> | readonly ApprovalPolicy<unknown>[] | undefined,
  own: Approval<any> | undefined,
  context: ApprovalContext<unknown>,
  options: { memory?: ApprovalMemory; memoryKey?: string; pending?: readonly string[]; recheck?: boolean; agentDenyOnly?: boolean } = {}
): Promise<ApprovalDecision> {
  const configuration = typeof own === "object" ? own : undefined;
  const agents = typeof agent === "function" ? [agent] : agent ?? [];
  const policies = [...agents, typeof own === "function" ? own : configuration?.request];
  const active: Evaluation = {
    memory: options.memory ?? {}, memoryKey: options.memoryKey ?? approvalMemoryKey({ tool: context.toolName }),
    pending: options.pending ?? [], statuses: new WeakMap<object, string>(), steered: false,
  };
  const evaluated: EvaluatedContext = { ...context, [evaluationKey]: active };
  let chosen: ApprovalDecision = { status: "not-applicable" };
  let remember: string | undefined;
  for (const [index, policy] of policies.entries()) {
    if (policy === undefined) continue;
    const status = await policy(evaluated);
    const decision = normalize(status);
    const result: ApprovalDecision = options.agentDenyOnly && index < agents.length && decision.status !== "denied"
      ? { status: "approved" } : decision;
    if (precedence[result.status] >= precedence[chosen.status]) {
      chosen = result;
      remember = typeof status === "object" && status !== null ? active.statuses.get(status) : undefined;
    }
    if (chosen.status === "denied") return chosen;
  }
  if (chosen.status !== "user-approval" || options.recheck) return chosen;
  const prompt = configuration?.prompt?.({
    input: context.toolInput, toolName: context.toolName, callId: context.callId,
  }) ?? `Approve ${context.toolName}?`;
  if (typeof prompt !== "string" || !prompt.trim()) throw new Error("Invalid approval prompt.");
  const timeoutMs = parseApprovalTimeout(configuration?.timeout, '"approval.timeout"');
  return {
    ...chosen, prompt: prompt.slice(0, 4096),
    ...(configuration?.response && { customResponse: true }),
    ...(active.steered && { callerOnly: true }),
    ...(remember && { remember }),
    ...(timeoutMs !== undefined && { timeoutMs }),
  };
}

export interface ApprovalClearance {
  fingerprint: string;
  responder?: import("../channels/shims/channel.js").SessionAuthContext;
}

export interface EvaluatedApproval extends ApprovalDecision {
  startLabel?: string;
  fingerprint: string;
  input: import("ai").JSONValue;
}
