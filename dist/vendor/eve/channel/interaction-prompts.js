import { interactionOwner } from "../protocol/session-projection/selectors.js";
import { interaction, decidingAnswer, responderOf, } from "../protocol/session-projection/ui-selectors.js";
import { interactionBatches } from "../protocol/session-projection/ui-selectors.js";
export { interaction, signInEnding, } from "../protocol/session-projection/ui-selectors.js";
export function requestBatchOf(view, data) {
    const row = view.interactions[data.interactionId];
    const batch = interactionBatches(view).find((entries) => entries[0] === row);
    if (row === undefined || batch === undefined)
        return undefined;
    const requests = batch.flatMap((entry) => interaction(view, entry.interactionId) ?? []);
    if (requests.length === 0)
        return undefined;
    const owner = interactionOwner(view, row);
    const result = { requests, turnId: owner.turnId ?? "" };
    if (owner.taskId !== undefined)
        result.taskId = owner.taskId;
    if (row.origin !== undefined || row.request.kind === "question") {
        if ("callId" in row.subject)
            result.callId = row.subject.callId;
    }
    return result;
}
export function requestSettlementOf(view, data) {
    const row = view.interactions[data.interactionId];
    if (row === undefined || row.request.kind === "sign-in")
        return undefined;
    const settled = {
        interactionId: row.interactionId,
        kind: row.request.kind,
        outcome: data.outcome,
    };
    const answer = decidingAnswer({ ...row, response: data.response });
    if (answer !== undefined)
        settled.answer = answer;
    if (data.reason !== undefined)
        settled.reason = data.reason;
    const responder = data.cause !== undefined && "responseId" in data.cause
        ? responderOf(view, data.cause.responseId)
        : undefined;
    if (responder !== undefined)
        settled.responder = responder;
    return settled;
}
export function refusedAnswerOf(view, data) {
    if (data.outcome !== "refused" && data.outcome !== "failed")
        return undefined;
    const row = view.responses[data.responseId];
    if (row === undefined)
        return undefined;
    const refused = {
        interactionId: row.interactionId,
        outcome: data.outcome,
    };
    if (data.reason !== undefined)
        refused.reason = data.reason;
    const responder = responderOf(view, data.responseId);
    if (responder !== undefined)
        refused.responder = responder;
    return refused;
}
export function optionStyle(option) {
    const { style } = option;
    return style === "primary" || style === "danger" || style === "default" ? style : undefined;
}
