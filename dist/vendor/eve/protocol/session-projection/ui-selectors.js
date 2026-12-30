import { displayTitle } from "./display-name.js";
import { askedCall } from "./reader.js";
import { activeTurn, answeredInteractionIds, callRun, callTurn, interactionOwner, openInteractions, runTurn, waiting, } from "./selectors.js";
export { waiting };
import { ownerOf } from "./tree.js";
export function conversation(view) {
    const selection = view.selection;
    const start = selection === undefined ? view.session.latestTurnId : selection?.turnId;
    const turns = [];
    const seen = new Set();
    let id = start;
    while (id !== undefined && id !== null && !seen.has(id)) {
        seen.add(id);
        const row = view.turns[id];
        if (row === undefined)
            break;
        turns.push(row);
        id = row.follows;
    }
    return turns.reverse();
}
export function reply(view, turnId) {
    const ids = view.turns[turnId]?.reply ?? [];
    return ids.flatMap((partId) => {
        const part = view.parts[partId];
        return part === undefined ||
            (part.runId !== undefined && view.runs[part.runId]?.outcome === "abandoned")
            ? []
            : [part];
    });
}
export function replyText(view, turnId) {
    const text = reply(view, turnId).flatMap((part) => part.kind === "text" && typeof part.value === "string" ? [part.value] : []);
    return text.length === 0 ? undefined : text.join("\n");
}
export function interactionBatches(view, options = {}) {
    const batches = new Map();
    const rows = Object.values(view.interactions).sort((a, b) => a.introducedAt - b.introducedAt);
    for (const row of rows) {
        if (row.request.kind === "sign-in" && options.signIns !== true)
            continue;
        const batch = batches.get(row.introducedAt);
        if (batch === undefined)
            batches.set(row.introducedAt, [row]);
        else
            batch.push(row);
    }
    return [...batches.values()];
}
export function failure(view, turnId) {
    const row = turnId === undefined ? undefined : view.turns[turnId];
    if (row?.outcome === "failed")
        return row.error ?? { code: "TURN_FAILED", message: "The turn failed." };
    if (view.session.outcome === "failed") {
        return view.session.error ?? { code: "SESSION_FAILED", message: "The session failed." };
    }
    return undefined;
}
export function callOutputSource(view, callId) {
    const seen = new Set();
    let row = view.calls[callId];
    while (row !== undefined && !seen.has(row.callId)) {
        seen.add(row.callId);
        if (row.outcome !== "completed" || row.outputOf === undefined)
            return row;
        row = view.calls[row.outputOf.callId];
    }
    return undefined;
}
export function isWorking(view, taskId) {
    if (view.session.status === "ended" || view.tasks[taskId]?.status !== "running")
        return false;
    return Object.values(view.calls).some((row) => row.status !== "settled" && callTask(view, row) === taskId);
}
export function tasks(view, filter = {}) {
    return Object.values(view.tasks).filter((row) => {
        switch (filter.status) {
            case undefined:
                return true;
            case "ended":
                return row.status === "ended";
            case "working":
                return isWorking(view, row.taskId);
            case "idle":
                return row.status === "running" && !isWorking(view, row.taskId);
        }
    });
}
export function queue(view) {
    if (view.session.status === "ended")
        return [];
    return Object.values(view.deliveries)
        .filter((row) => row.status === "admitted")
        .sort((a, b) => a.introducedAt - b.introducedAt);
}
export function idle(view) {
    if (view.session.status === "ended")
        return true;
    const active = activeTurn(view);
    if (active !== undefined && waiting(view, active.turnId)?.on !== "interaction")
        return false;
    if (Object.values(view.changes).some((row) => row.status === "running"))
        return false;
    if (queue(view).length > 0)
        return false;
    return !Object.keys(view.tasks).some((taskId) => isWorking(view, taskId));
}
export function ownApproval(view, callId) {
    let found;
    for (const row of Object.values(view.interactions)) {
        if (row.request.kind === "approval" &&
            row.origin === undefined &&
            "callId" in row.subject &&
            row.subject.callId === callId)
            found = row;
    }
    return found;
}
export function callState(view, callId) {
    const row = view.calls[callId];
    if (row === undefined)
        return undefined;
    if (row.status === "settled") {
        switch (row.outcome) {
            case "completed":
            case "failed":
            case "rejected":
                return row.outcome;
            case "interrupted":
            case "abandoned":
                return "cancelled";
            default:
                return "failed";
        }
    }
    const answered = answeredInteractionIds(view);
    const waits = openInteractions(view, { about: { callId } }).filter((entry) => !answered.has(entry.interactionId));
    if (waits.length > 0) {
        const own = ownApproval(view, callId);
        return waits.some((entry) => entry === own) ? "approval" : "blocked";
    }
    return row.status === "requested" ? "requested" : "running";
}
export function callLabel(row, preview) {
    return (row.label ??
        (row.status === "settled" ? undefined : preview?.label) ??
        row.capability.label ??
        displayTitle(row.capability.name));
}
/**
 * Whether readers showing activity show a call, from its capability or observation: not eve's task
 * controls, and not a call whose tool set `label: false`.
 */
export function showsActivity(call) {
    return call.kind !== "control" && call.hidden !== true;
}
export function activity(view, filter = {}) {
    const row = filter.turnId === undefined ? activeTurn(view) : view.turns[filter.turnId];
    const compacting = Object.values(view.changes).some((change) => change.status === "running" &&
        change.kind === "compaction" &&
        (row === undefined || change.turnId === undefined || change.turnId === row.turnId));
    if (compacting)
        return { kind: "compacting" };
    if (row === undefined || row.status === "settled")
        return { kind: "idle" };
    const waits = waiting(view, row.turnId);
    if (waits?.on === "interaction")
        return { interactions: waits.interactions, kind: "waiting-on-interaction" };
    if (waits?.on === "work") {
        const working = waits.tasks.filter((task) => {
            const starter = view.calls[task.startedBy.callId];
            return starter === undefined || showsActivity(starter.capability);
        });
        if (working.length > 0)
            return { kind: "waiting-on-tasks", tasks: working };
        const shown = waits.calls.filter((entry) => showsActivity(entry.capability));
        if (shown.length === 0 && waits.calls.length > 0)
            return { kind: "thinking" };
        return { kind: "calling", names: shown.map((entry) => callLabel(entry)) };
    }
    const running = Object.values(view.calls).filter((entry) => entry.status === "running" &&
        showsActivity(entry.capability) &&
        callTask(view, entry) === undefined &&
        callTurn(view, entry) === row.turnId);
    if (running.length > 0)
        return { kind: "calling", names: running.map((entry) => callLabel(entry)) };
    return { kind: "thinking" };
}
export function callTask(view, entry) {
    return ownerOf(view, { family: "call", id: entry.callId }, "task");
}
export function partTurn(view, row) {
    return row.runId === undefined ? row.turnId : runTurn(view, row.runId);
}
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
