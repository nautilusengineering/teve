import { ApplicationFailure } from "@temporalio/common";
import { clientJson, clientToolValue, CLIENT_TOOL_TURN_BYTES } from "./client-tool-schema.js";
import { taskOwner } from "./execution/tasks/table.js";
import { RELAY_ID_PREFIX } from "./execution/tasks/types.js";
import { CLIENT_TOOL_CLAIM_HEX, clientToolResultKind, utf8Length, validateEphemeralContext } from "./shared.js";
export const CLIENT_TOOL_TIMEOUT_MS = 15 * 60 * 1000;
export const APPROVAL_TIMEOUT_MS = 24 * 60 * 60 * 1000;
export const APPROVAL_ID_PREFIX = "approval_";
export { RELAY_ID_PREFIX };
export const isBudgetInteraction = (id) => /:limit:usage:\d+$/.test(id);
export const usesRespondUpdate = (id) => id.startsWith(APPROVAL_ID_PREFIX) || id.startsWith(RELAY_ID_PREFIX) || isBudgetInteraction(id);
export const APPROVAL_OPTIONS = [
    { id: "approve", label: "Approve", style: "primary" },
    { id: "deny", label: "Deny", style: "danger" },
];
const BUDGET_OPTIONS = [
    { id: "approve", label: "Approve", description: "Start a new usage window", style: "primary" },
    { id: "deny", label: "Stop", description: "Stop now", style: "danger" },
];
export function identified(auth) {
    return !!auth && typeof auth.authenticator === "string" && !!auth.authenticator &&
        typeof auth.principalType === "string" && !!auth.principalType && auth.principalType !== "anonymous" &&
        typeof auth.principalId === "string" && !!auth.principalId &&
        (auth.issuer === undefined || typeof auth.issuer === "string");
}
export const principalTuple = (auth) => [auth.authenticator, auth.issuer ?? "", auth.principalType, auth.principalId];
export function samePrincipal(left, right) {
    return identified(left) && identified(right) && principalTuple(left).every((field, i) => field === principalTuple(right)[i]);
}
const refusal = (message, code) => ApplicationFailure.nonRetryable(message, code);
const stale = () => refusal("The interaction no longer waits for this response.", "InteractionStale");
function decisionOf(answer) {
    if (answer.optionId === "approve")
        return "approve";
    if (answer.optionId === "deny" || answer.optionId === "cancel")
        return "deny";
    throw refusal("Choose approve or deny for each interaction.", "InteractionInvalid");
}
export function responseSignature(input) {
    return JSON.stringify([input.answers.some(({ interactionId }) => interactionId.startsWith(RELAY_ID_PREFIX))
            ? taskOwner(input.auth) : principalTuple(input.auth), input.answers.map(({ interactionId, optionId, text }) => [interactionId, optionId, text])]);
}
export class Interactions {
    publish;
    rows = new Map();
    receipts = new Map();
    remembered = new Map();
    lockedRows = new Set();
    activeDeliveries = new Set();
    attempts = 0;
    clientToolBytes = 0;
    constructor(publish, restored) {
        this.publish = publish;
        for (const [key, value] of restored?.memory ?? [])
            this.remembered.set(key, value);
        for (const row of restored?.receipts ?? [])
            this.receipts.set(row[0], row);
    }
    isResponding(deliveryId) {
        return this.activeDeliveries.has(deliveryId);
    }
    get busy() {
        return this.rows.size > 0 || this.activeDeliveries.size > 0;
    }
    resetTurn() {
        this.attempts = 0;
        this.clientToolBytes = 0;
    }
    pending(auth) {
        return [...this.rows.values()]
            .filter((row) => auth === undefined || row.kind === "approval" ||
            (samePrincipal(auth, row.requester) && (row.kind !== "relay" || taskOwner(auth ?? null) === taskOwner(row.requester))))
            .map((row) => row.kind === "client-tool" && samePrincipal(auth, row.requester)
            ? { ...row.pending, claimed: row.claim !== undefined } : row.pending);
    }
    approvalProgram(interactionId) {
        const row = this.rows.get(interactionId);
        return row?.kind === "approval" ? row.programTaskId : undefined;
    }
    memoryFor(key) {
        const remembered = this.remembered.get(key);
        return {
            memory: remembered ? { [key]: remembered } : {},
            pending: [...this.rows.values()].some((row) => row.kind === "approval" && row.evaluation.remember === key) ? [key] : [],
        };
    }
    carry() {
        if (this.remembered.size === 0 && this.receipts.size === 0)
            return undefined;
        const memory = [...this.remembered];
        const receipts = [...this.receipts.values()];
        while (memory.length > 0 && utf8Length(JSON.stringify(memory)) > 64 * 1024)
            memory.shift();
        while (receipts.length > 0 && utf8Length(JSON.stringify(receipts)) > 128 * 1024)
            receipts.shift();
        return memory.length === 0 && receipts.length === 0 ? undefined : { memory, receipts };
    }
    open(args) {
        if (this.rows.size >= 16)
            throw refusal("Too many tool approvals are pending.", "ApprovalUnavailable");
        const { call, evaluation, requester } = args;
        const toolName = call.programAgent?.target ?? call.tool;
        const pending = {
            interactionId: args.id, turnId: args.turnId, toolName,
            ...(args.expiresAt !== undefined && { expiresAt: args.expiresAt }),
            input: evaluation.input,
            request: {
                kind: "approval", prompt: evaluation.prompt ?? `Approve ${toolName}?`,
                display: "confirmation", options: APPROVAL_OPTIONS,
            },
            subject: { callId: call.callId },
            ...(!evaluation.customResponse || evaluation.callerOnly ? { audience: { principalIds: [requester.principalId] } } : {}),
        };
        const row = {
            kind: "approval", pending, call, requester, evaluation, generation: args.generation, programTaskId: args.programTaskId,
        };
        this.publishOpen(row);
        return row;
    }
    openBudget(id, turnId, requester) {
        if (this.rows.size >= 16 || this.rows.has(id))
            throw refusal("Too many interactions are pending.", "InteractionConflict");
        const row = {
            kind: "budget", requester,
            pending: {
                interactionId: id, turnId, toolName: "Session usage limit", input: null,
                subject: { turnId },
                audience: { principalIds: [requester.principalId] },
                request: {
                    kind: "budget", allowFreeform: false, display: "confirmation", options: BUDGET_OPTIONS,
                    prompt: "This session has hit its usage limit. This is a guardrail against defective " +
                        "long-running sessions. If session activity looks fine, just approve to keep going.",
                },
            },
        };
        this.publishOpen(row);
        return row;
    }
    relay(id) {
        const row = this.rows.get(id);
        return row?.kind === "relay" ? row : undefined;
    }
    openRelay(row) {
        if (this.rows.size >= 16 || this.rows.has(row.pending.interactionId))
            return false;
        this.publishOpen(row);
        return true;
    }
    closeRelays(taskId) {
        for (const row of this.rows.values()) {
            if (row.kind === "relay" && row.route.admission.binding.taskId === taskId)
                this.settle(row, "interrupted");
        }
    }
    publishOpen(row) {
        const { turnId: _turn, toolName: _tool, input: _input, expiresAt: _expires, outputSchema: _schema, ...opened } = row.pending;
        this.rows.set(opened.interactionId, row);
        this.publish({ type: "interaction.opened", ...opened });
    }
    checkClientBudget(bytes) {
        if (this.clientToolBytes + bytes > CLIENT_TOOL_TURN_BYTES) {
            throw refusal("The turn reached its client-tool interaction budget.", "InteractionConflict");
        }
    }
    reserveClient(input, outputSchema) {
        const bytes = clientJson(input, "Client tool input").bytes + clientJson(outputSchema, "Client tool output schema").bytes + 1024;
        this.checkClientBudget(bytes);
        this.clientToolBytes += bytes;
    }
    openClient(args, started) {
        if (this.rows.size >= 16)
            throw refusal("Too many interactions are pending.", "InteractionConflict");
        const { interactionId, turnId, call, input, outputSchema, requester, expiresAt } = args;
        const row = {
            kind: "client-tool", requester,
            pending: {
                interactionId, turnId, toolName: call.tool, expiresAt, input, outputSchema,
                request: { kind: "client-tool", prompt: `Complete ${call.tool}.` },
                subject: { callId: call.callId }, audience: { principalIds: [requester.principalId] },
            },
        };
        started();
        this.publishOpen(row);
        return row;
    }
    clientRow(input, now, turnId) {
        if (!input || typeof input.interactionId !== "string" || input.interactionId.length > 128 ||
            typeof input.digest !== "string" || !CLIENT_TOOL_CLAIM_HEX.test(input.digest)) {
            throw refusal("A valid interaction ID and client claim are required.", "InteractionInvalid");
        }
        const row = this.rows.get(input.interactionId);
        if (row?.kind !== "client-tool" || row.pending.turnId !== turnId || row.pending.expiresAt <= now)
            throw stale();
        if (!samePrincipal(input.auth, row.requester) || JSON.stringify(input.auth).length > 8 * 1024) {
            throw refusal("Only the requester can complete this client tool.", "InteractionForbidden");
        }
        return row;
    }
    validateClaim(input, now, turnId) {
        const row = this.clientRow(input, now, turnId);
        if (row.claim !== undefined && row.claim !== input.digest) {
            throw refusal("Another client already claimed this tool.", "InteractionConflict");
        }
        return row;
    }
    claim(input, now, turnId) {
        const row = this.validateClaim(input, now, turnId);
        row.claim = input.digest;
        return { interactionId: input.interactionId };
    }
    validateResult(input, now, turnId) {
        const row = this.clientRow(input, now, turnId);
        if (row.claim !== input.digest)
            throw refusal("This client does not hold the tool claim.", "InteractionForbidden");
        const kind = clientToolResultKind(input);
        if (kind === undefined) {
            throw refusal("Provide exactly one output or nonempty error.", "InteractionInvalid");
        }
        const hasOutput = kind === "output";
        let checked;
        try {
            checked = hasOutput ? clientToolValue(row.pending.outputSchema, input.output, "Client tool output", true)
                : clientJson(input.error, "Client tool error", undefined, true);
        }
        catch (error) {
            throw refusal(error.message, "InteractionInvalid");
        }
        this.checkClientBudget(checked.bytes);
        const result = hasOutput ? { output: checked.value } : { error: input.error };
        return { row, result, bytes: checked.bytes };
    }
    submitResult(input, now, turnId) {
        const { row, result, bytes } = this.validateResult(input, now, turnId);
        this.clientToolBytes += bytes;
        row.result = result;
        this.settle(row, result.error === undefined ? "accepted" : "failed");
        return { interactionId: input.interactionId };
    }
    settle(row, outcome, decision, responseId) {
        if (row.resolution !== undefined)
            return;
        row.resolution = { outcome, ...(decision && { decision }), ...(responseId && { responseId }) };
        if (row.kind === "relay" && row.response?.pending && row.response.result === undefined) {
            this.publish({ type: "response.settled", responseId: row.response.id, outcome: "withdrawn" });
        }
        this.rows.delete(row.pending.interactionId);
        this.publish({
            type: "interaction.settled", interactionId: row.pending.interactionId, outcome,
            ...(outcome === "withdrawn" && { reason: "superseded-by-message" }),
            ...(responseId && { cause: { responseId } }),
        });
    }
    hasRelays() {
        return Array.from(this.rows.values()).some((row) => row.kind === "relay");
    }
    closeApproval(id, outcome) {
        const row = this.rows.get(id);
        if (row?.kind !== "approval" && row?.kind !== "budget")
            return false;
        this.settle(row, outcome);
        return true;
    }
    withdrawApprovals() {
        for (const row of this.rows.values()) {
            if (row.kind === "approval")
                this.settle(row, "withdrawn");
        }
    }
    closeAll(outcome, closeRelay, keep) {
        for (const row of this.rows.values()) {
            if (keep?.(row.pending.interactionId))
                continue;
            this.settle(row, outcome);
            if (row.kind === "relay")
                closeRelay?.(row.route);
        }
    }
    validate(input, now) {
        if (!input || typeof input.deliveryId !== "string" || !input.deliveryId || input.deliveryId.length > 128 ||
            !Array.isArray(input.answers) || input.answers.length < 1 || input.answers.length > 16) {
            throw refusal("A response needs a delivery ID and between 1 and 16 answers.", "InteractionInvalid");
        }
        if (!identified(input.auth) || JSON.stringify(input.auth).length > 8 * 1024) {
            throw refusal("An identified responder is required.", "InteractionForbidden");
        }
        if (input.ephemeralContext !== undefined) {
            const error = validateEphemeralContext(input.ephemeralContext);
            if (error)
                throw refusal(error, "InteractionInvalid");
        }
        const ids = new Set();
        for (const answer of input.answers) {
            if (!answer || typeof answer.interactionId !== "string" || !answer.interactionId || answer.interactionId.length > 128 ||
                ids.has(answer.interactionId) || (answer.optionId !== undefined &&
                (typeof answer.optionId !== "string" || answer.optionId.length > 128)) ||
                (answer.text !== undefined && (typeof answer.text !== "string" ||
                    answer.text.length > (answer.interactionId.startsWith(RELAY_ID_PREFIX) ? 4096 : 1024) ||
                    (!answer.interactionId.startsWith(RELAY_ID_PREFIX) && decisionOf(answer) !== "deny")))) {
                throw refusal("Each answer must target a different interaction, with a denial note of at most 1,024 characters.", "InteractionInvalid");
            }
            if (!answer.interactionId.startsWith(RELAY_ID_PREFIX))
                decisionOf(answer);
            ids.add(answer.interactionId);
        }
        const signature = responseSignature(input);
        const saved = this.receipts.get(input.deliveryId);
        if (saved !== undefined) {
            if (saved[1] !== signature)
                throw refusal("This delivery ID already has a different response.", "InteractionConflict");
            return { prior: saved[2], signature, rows: [] };
        }
        if (this.attempts >= 64 || this.activeDeliveries.has(input.deliveryId) ||
            [...ids].some((id) => this.lockedRows.has(id))) {
            throw refusal("An approval response is already in progress or the turn reached its submission limit.", "InteractionConflict");
        }
        const rows = input.answers.map(({ interactionId, optionId, text }) => {
            const row = this.rows.get(interactionId);
            if (row === undefined || row.kind === "client-tool" || (row.kind === "relay" && row.response?.result === "applied") ||
                (row.pending.expiresAt !== undefined && row.pending.expiresAt <= now))
                throw stale();
            if (row.kind === "relay" && row.response?.pending) {
                throw refusal("An answer to this delegated request is still pending.", "InteractionConflict");
            }
            if (row.kind === "relay" && (!samePrincipal(input.auth, row.requester) || taskOwner(input.auth) !== taskOwner(row.requester))) {
                throw refusal("Only the delegated task's requester can respond.", "InteractionForbidden");
            }
            if (row.pending.request.kind === "budget" &&
                ((optionId !== "approve" && optionId !== "deny") || text !== undefined)) {
                throw refusal("Choose Approve or Stop for the usage limit.", "InteractionInvalid");
            }
            if (row.kind === "budget" && (!samePrincipal(input.auth, row.requester) || taskOwner(input.auth) !== taskOwner(row.requester))) {
                throw refusal("Only the requester can approve more session usage.", "InteractionForbidden");
            }
            if (row.kind === "approval" && (!row.evaluation.customResponse || row.evaluation.callerOnly) && !samePrincipal(input.auth, row.requester)) {
                throw refusal("Only the person who requested this action can respond to this approval.", "InteractionForbidden");
            }
            return row;
        });
        if (rows.some((row) => row.kind === "relay") && rows.length !== 1) {
            throw refusal("Submit each delegated answer separately.", "InteractionInvalid");
        }
        return { rows, signature };
    }
    saveReceipt(input, signature, responseIds, pending) {
        const receipt = { deliveryId: input.deliveryId, responseIds, ...(pending && { pending }) };
        this.receipts.set(input.deliveryId, [input.deliveryId, signature, receipt]);
        const bytes = () => [...this.receipts.values()].reduce((size, value) => size + JSON.stringify(value).length * 4, 0);
        while (this.receipts.size > 32 || (this.receipts.size > 1 && bytes() > 128 * 1024)) {
            this.receipts.delete(this.receipts.keys().next().value);
        }
        return receipt;
    }
    acknowledgeRelay(row, responseId, result, settlement) {
        const response = row.response;
        const matches = response !== undefined && response.result === undefined && response.id === responseId;
        if (matches)
            response.result = result;
        if (settlement !== undefined)
            this.settle(row, settlement, undefined, responseId);
        if (matches && response.pending) {
            this.publish({ type: "response.settled", responseId: response.id, outcome: result });
            if (result === "refused")
                delete row.response;
        }
    }
    async respondRelay(input, row, signature, responseId, send) {
        const { interactionId } = row.pending;
        const { optionId, text } = input.answers[0];
        this.activeDeliveries.add(input.deliveryId);
        this.lockedRows.add(interactionId);
        this.attempts++;
        row.response = { id: responseId };
        try {
            this.publish({
                type: "response.submitted", interactionId, responseId, deliveryId: input.deliveryId,
                value: { optionId, text },
            });
            this.publish({ type: "response.admitted", responseId });
            const applied = await send();
            if (applied === "pending") {
                row.response.pending = true;
                return this.saveReceipt(input, signature, [responseId], true);
            }
            if (applied === "undelivered") {
                this.publish({ type: "response.settled", responseId, outcome: "withdrawn" });
                throw stale();
            }
            if (!applied) {
                this.publish({ type: "response.settled", responseId, outcome: row.resolution ? "withdrawn" : "refused" });
                if (row.resolution)
                    throw stale();
                throw refusal("The delegated session refused this answer.", "InteractionForbidden");
            }
            this.publish({ type: "response.settled", responseId, outcome: "applied" });
            return this.saveReceipt(input, signature, [responseId]);
        }
        finally {
            if (row.response?.result !== "applied" && !row.response?.pending)
                delete row.response;
            this.activeDeliveries.delete(input.deliveryId);
            this.lockedRows.delete(interactionId);
        }
    }
    async respond(input, now, authorize, applied, forwardedResponseId) {
        const { signature, prior, rows: records } = this.validate(input, now());
        if (prior !== undefined)
            return prior;
        const rows = records.filter((row) => row.kind !== "relay");
        if (rows.length !== records.length)
            throw stale();
        this.activeDeliveries.add(input.deliveryId);
        this.attempts += 1;
        for (const row of rows)
            this.lockedRows.add(row.pending.interactionId);
        try {
            const decisions = input.answers.map((answer) => ({
                response: { principal: input.auth, decision: decisionOf(answer) },
                ...(answer.text?.trim() && { note: answer.text.trim() }),
            }));
            const checks = await Promise.allSettled(rows.flatMap((row, index) => row.kind === "approval" && row.evaluation.customResponse ? [authorize(row, decisions[index].response)] : []));
            for (const check of checks)
                if (check.status === "rejected")
                    throw check.reason;
            for (const row of rows) {
                if (this.rows.get(row.pending.interactionId) !== row ||
                    (row.pending.expiresAt !== undefined && row.pending.expiresAt <= now()))
                    throw stale();
            }
            const responseIds = rows.map((row, index) => {
                const { interactionId } = row.pending;
                const responseId = forwardedResponseId ?? `${interactionId}:response`;
                const decision = decisions[index];
                this.publish({
                    type: "response.submitted", interactionId, responseId, deliveryId: input.deliveryId,
                    value: { optionId: decision.response.decision, ...(decision.note && { text: decision.note }) },
                });
                this.publish({ type: "response.admitted", responseId });
                return responseId;
            });
            const remembered = new Map();
            for (const [index, row] of rows.entries()) {
                const responseId = responseIds[index];
                const decision = decisions[index];
                const outcome = decision.response.decision === "approve" ? "accepted" : "declined";
                this.settle(row, outcome, decision, responseId);
                this.publish({ type: "response.settled", responseId, outcome: "applied" });
                applied(row, decision.response);
                const key = row.kind === "approval" ? row.evaluation.remember : undefined;
                if (key !== undefined && remembered.get(key) !== "declined")
                    remembered.set(key, outcome);
            }
            for (const [key, value] of remembered) {
                this.remembered.delete(key);
                this.remembered.set(key, value);
            }
            while (this.remembered.size > 128)
                this.remembered.delete(this.remembered.keys().next().value);
            return this.saveReceipt(input, signature, responseIds);
        }
        finally {
            this.activeDeliveries.delete(input.deliveryId);
            for (const row of rows)
                this.lockedRows.delete(row.pending.interactionId);
        }
    }
}
