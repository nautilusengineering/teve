import { answeredInteractionIds, callRun, callTurn, interactionOwner, openInteractions, } from "./selectors.js";
export function runPlace(view, runId) {
    const row = runId === undefined ? undefined : view.runs[runId];
    if (row === undefined || row.step === undefined || !("turnId" in row.owner))
        return undefined;
    return { stepIndex: row.step, turnId: row.owner.turnId };
}
export function partPlace(view, row) {
    if (row.runId !== undefined)
        return runPlace(view, row.runId);
    return row.turnId === undefined
        ? undefined
        : { stepIndex: turnStepAt(view, row.turnId, row.introducedAt), turnId: row.turnId };
}
export function turnStepAt(view, turnId, position = Infinity) {
    let step = 0;
    for (const row of Object.values(view.runs)) {
        if (row.step === undefined || row.introducedAt > position)
            continue;
        if ("turnId" in row.owner && row.owner.turnId === turnId)
            step = Math.max(step, row.step);
    }
    return step;
}
export function callPlace(view, callId) {
    const row = view.calls[callId];
    if (row === undefined)
        return undefined;
    const place = runPlace(view, callRun(view, row));
    if (place !== undefined)
        return place;
    const turnId = callTurn(view, row) ?? view.session.latestTurnId;
    return turnId === undefined
        ? undefined
        : { stepIndex: turnStepAt(view, turnId, row.introducedAt), turnId };
}
export const SUPERSEDED_BY_MESSAGE = "superseded-by-message";
export function askedCall(view, row) {
    if (row.origin !== undefined)
        return row.origin.call;
    if (!("callId" in row.subject))
        return undefined;
    const call = view.calls[row.subject.callId];
    if (call === undefined)
        return undefined;
    return call.input === undefined
        ? { callId: call.callId, name: call.capability.name }
        : { callId: call.callId, input: call.input, name: call.capability.name };
}
export function interactionPlace(view, row) {
    const owner = interactionOwner(view, row);
    const turnId = owner.turnId ?? view.session.latestTurnId ?? "turn_0";
    const place = {
        stepIndex: turnStepAt(view, turnId, row.introducedAt),
        turnId,
    };
    const taskId = owner.taskId ?? ("taskId" in row.subject ? row.subject.taskId : undefined);
    if (taskId !== undefined)
        place.taskId = taskId;
    return place;
}
export function interaction(view, interactionId) {
    const row = view.interactions[interactionId];
    if (row === undefined)
        return undefined;
    let request = row.request;
    if (row.request.signIn !== undefined) {
        const { callbackUrl: _callbackUrl, ...signIn } = row.request.signIn;
        request = { ...row.request, signIn };
    }
    const shown = {
        ...interactionPlace(view, row),
        interactionId,
        request,
        status: row.status,
    };
    const call = askedCall(view, row);
    if (call !== undefined)
        shown.call = call;
    if (row.outcome !== undefined)
        shown.outcome = row.outcome;
    if (row.reason !== undefined)
        shown.reason = row.reason;
    let answer = decidingAnswer(row);
    if (row.status === "open") {
        for (const response of Object.values(view.responses)) {
            if (response.interactionId !== interactionId || response.status === "settled")
                continue;
            if (response.value !== undefined)
                answer = { ...response.value, interactionId };
        }
    }
    if (answer !== undefined)
        shown.answer = answer;
    return shown;
}
export function decidingAnswer(row) {
    const value = row.response;
    if (value === undefined)
        return undefined;
    const answer = {
        interactionId: row.interactionId,
    };
    if (typeof value.optionId === "string")
        answer.optionId = value.optionId;
    if (typeof value.text === "string")
        answer.text = value.text;
    return answer.optionId === undefined && answer.text === undefined ? undefined : answer;
}
export function responderOf(view, responseId) {
    const response = view.responses[responseId];
    return response === undefined ? undefined : view.deliveries[response.deliveryId]?.principal;
}
export function openRequests(view) {
    if (view === undefined)
        return [];
    return openInteractions(view).filter((row) => row.request.kind !== "sign-in");
}
export function openSignIns(view) {
    return view === undefined ? [] : openInteractions(view, { kind: "sign-in" });
}
/** How a sign-in's end reads to a person: connected, or why it didn't. */
export function signInEnding(outcome) {
    switch (outcome) {
        case "accepted":
            return "connected";
        case "declined":
        case "invalid":
            return "declined";
        case "failed":
            return "failed";
        case "expired":
            return "timed out";
        default:
            return "cancelled";
    }
}
export function promptQueueHead(view, answered = () => false) {
    const admitted = answeredInteractionIds(view);
    const open = openRequests(view).filter((row) => !answered(row.interactionId) && !admitted.has(row.interactionId));
    return open.find((row) => row.request.kind === "budget") ?? open[0];
}
