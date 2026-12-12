import { msToNumber } from "@temporalio/common/lib/time.js";
export const APPROVAL_INPUT_BYTES = 96 * 1024;
const precedence = { "not-applicable": 0, approved: 1, "user-approval": 2, denied: 3 };
export function approvalMemoryKey(call) {
    const name = call.programAgent?.target ?? call.tool;
    if (call.connectionOperation)
        return JSON.stringify(["connection", call.connectionOperation.version, name, "once"]);
    if (call.clientDeclaration !== undefined)
        return JSON.stringify(["declared-client", "message", name, "once"]);
    const source = call.programAgent === undefined ? call.deferredSource ?? call.offering?.source ?? name : `task:${name}`;
    const kind = call.clientTool ? "authored-client"
        : source.startsWith("builtin:") ? "builtin"
            : source.startsWith("connection:") ? "connection"
                : source.startsWith("task:") ? "subagent" : "authored";
    return JSON.stringify([kind, source, name, "once"]);
}
const evaluationKey = Symbol.for("teve.approval-evaluation");
export function rememberOnce(context) {
    const active = context[evaluationKey];
    const key = active?.memoryKey ?? approvalMemoryKey({ tool: context.toolName });
    if (active?.memory[key] === "accepted" && !active.pending.includes(key))
        return "approved";
    const status = Object.freeze({ type: "user-approval" });
    active?.statuses.set(status, key);
    return status;
}
export function markSteered(context) {
    const active = context[evaluationKey];
    if (active)
        active.steered = true;
}
function normalize(value) {
    if (value === undefined || value === false)
        return { status: "not-applicable" };
    if (value === true)
        return { status: "user-approval" };
    const status = typeof value === "object" && value !== null ? value.type : value;
    if (typeof status !== "string" || !Object.hasOwn(precedence, status)) {
        throw new Error("Invalid approval status.");
    }
    const reason = typeof value === "object" && value !== null ? value.reason : undefined;
    if (reason !== undefined && typeof reason !== "string")
        throw new Error("Invalid approval reason.");
    return { status, ...(reason && { reason: reason.slice(0, 1024) }) };
}
export function parsePositiveDuration(value, label, orNull = false) {
    let ms = Number.NaN;
    if (typeof value === "number" || typeof value === "string") {
        try {
            ms = msToNumber(value);
        }
        catch {
        }
    }
    if (!Number.isFinite(ms) || !(ms > 0)) {
        throw new Error(`${label} must be a positive duration (such as "48 hours")${orNull ? " or null for no expiry" : ""}; received ${JSON.stringify(value)}.`);
    }
    return ms;
}
export function parseApprovalTimeout(value, label) {
    if (value === undefined)
        return undefined;
    if (value === null)
        return null;
    return parsePositiveDuration(value, label, true);
}
export function checkApprovalDefinition(value, file, agent = false) {
    if (value === undefined || typeof value === "function")
        return;
    if (!agent && value !== null && typeof value === "object" &&
        "request" in value && typeof value.request === "function" &&
        (!("prompt" in value) || value.prompt === undefined || typeof value.prompt === "function") &&
        (!("response" in value) || value.response === undefined || typeof value.response === "function")) {
        if ("timeout" in value)
            parseApprovalTimeout(value.timeout, `${file}: "approval.timeout"`);
        return;
    }
    throw new Error(`${file}: "approval" must be ${agent ? "a policy function" : "a policy function or a valid request configuration"}.`);
}
export async function evaluateApproval(agent, own, context, options = {}) {
    const configuration = typeof own === "object" ? own : undefined;
    const agents = typeof agent === "function" ? [agent] : agent ?? [];
    const policies = [...agents, typeof own === "function" ? own : configuration?.request];
    const active = {
        memory: options.memory ?? {}, memoryKey: options.memoryKey ?? approvalMemoryKey({ tool: context.toolName }),
        pending: options.pending ?? [], statuses: new WeakMap(), steered: false,
    };
    const evaluated = { ...context, [evaluationKey]: active };
    let chosen = { status: "not-applicable" };
    let remember;
    for (const [index, policy] of policies.entries()) {
        if (policy === undefined)
            continue;
        const status = await policy(evaluated);
        const decision = normalize(status);
        const result = options.agentDenyOnly && index < agents.length && decision.status !== "denied"
            ? { status: "approved" } : decision;
        if (precedence[result.status] >= precedence[chosen.status]) {
            chosen = result;
            remember = typeof status === "object" && status !== null ? active.statuses.get(status) : undefined;
        }
        if (chosen.status === "denied")
            return chosen;
    }
    if (chosen.status !== "user-approval" || options.recheck)
        return chosen;
    const prompt = configuration?.prompt?.({
        input: context.toolInput, toolName: context.toolName, callId: context.callId,
    }) ?? `Approve ${context.toolName}?`;
    if (typeof prompt !== "string" || !prompt.trim())
        throw new Error("Invalid approval prompt.");
    const timeoutMs = parseApprovalTimeout(configuration?.timeout, '"approval.timeout"');
    return {
        ...chosen, prompt: prompt.slice(0, 4096),
        ...(configuration?.response && { customResponse: true }),
        ...(active.steered && { callerOnly: true }),
        ...(remember && { remember }),
        ...(timeoutMs !== undefined && { timeoutMs }),
    };
}
