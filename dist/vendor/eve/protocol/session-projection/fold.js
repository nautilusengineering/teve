// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/protocol/session-projection/fold.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { FACT_CATALOG, isFactType, isProgressType } from "../session-events/catalog.js";
import { isObject } from "../session-events/json.js";
import { isOpen, parentOf, refOf, tableOf, turnOf, } from "./tree.js";
const ZERO = { cacheReadTokens: 0, cacheWriteTokens: 0, inputTokens: 0, outputTokens: 0 };
function dictionary(source) {
    return Object.assign(Object.create(null), source);
}
export function emptySessionView() {
    return {
        calls: dictionary(),
        changes: dictionary(),
        children: dictionary(),
        data: [],
        deliveries: dictionary(),
        interactions: dictionary(),
        parts: dictionary(),
        position: 0,
        responses: dictionary(),
        runs: dictionary(),
        session: { status: "new", turnCount: 0 },
        tasks: dictionary(),
        turns: dictionary(),
        usage: { byKind: dictionary(), total: ZERO },
    };
}
export function emptyPreviews() {
    return { calls: dictionary(), parts: dictionary() };
}
export function foldLine(view, line, position, options = {}) {
    const state = view;
    if (position < state.position)
        return;
    if (options.retention === "operational")
        prune(state, options.keep);
    state.position = position + 1;
    const previews = options.previews;
    if ("progress" in line) {
        if (previews !== undefined)
            foldProgress(state, previews, line.progress);
        return;
    }
    if (!Array.isArray(line.facts))
        return;
    for (const fact of line.facts)
        foldFact(state, previews, fact, { at: line.at, position });
}
export function foldLines(view, lines, startPosition, options = {}) {
    let position = startPosition;
    for (const line of lines) {
        foldLine(view, line, position, options);
        position += 1;
    }
}
export function copyView(view) {
    return {
        ...view,
        calls: dictionary(view.calls),
        changes: dictionary(view.changes),
        children: dictionary(view.children),
        data: [...(view.data ?? [])],
        deliveries: dictionary(view.deliveries),
        interactions: dictionary(view.interactions),
        parts: dictionary(view.parts),
        responses: dictionary(view.responses),
        runs: dictionary(view.runs),
        tasks: dictionary(view.tasks),
        turns: dictionary(view.turns),
    };
}
export function foldReceivedEvent(view, event, previews) {
    const state = view;
    const line = event.meta?.position?.line ?? state.position;
    const trailing = isProgressType(event.type) &&
        line === state.position - 1 &&
        (event.meta?.position?.index ?? 0) > 0;
    if (line < state.position && !trailing)
        return;
    const into = previews;
    if (isFactType(event.type))
        foldFact(state, into, event, { at: event.meta?.at ?? "", position: line });
    else if (into !== undefined && isProgressType(event.type))
        foldProgress(state, into, event);
    if (event.meta?.endOfLine !== false)
        state.position = line + 1;
}
function foldFact(view, previews, raw, at) {
    if (raw === null || typeof raw !== "object")
        return;
    const fact = raw;
    if (!isFactType(fact.type) || fact.data === null || typeof fact.data !== "object")
        return;
    if (view.session.status === "ended")
        return;
    if ((fact.type === "model.requested" ||
        fact.type === "call.requested" ||
        fact.type === "child.opened") &&
        !isObject(fact.data.owner))
        return;
    const introduced = { introducedAt: at.position, startedAt: at.at };
    if (foldLifecycle(view, fact, introduced, at)) {
        foldSpecifics(view, previews, fact, at);
        return;
    }
    switch (fact.type) {
        case "session.started": {
            if (view.session.status !== "new")
                return;
            const { parent, runtime } = fact.data;
            view.session = { ...view.session, parent, runtime, startedAt: at.at, status: "open" };
            return;
        }
        case "session.ended": {
            const { cause, error, outcome } = fact.data;
            if (typeof outcome !== "string")
                return;
            view.session = {
                ...view.session,
                cause,
                closedAt: at.position,
                endedAt: at.at,
                error,
                outcome,
                status: "ended",
            };
            return;
        }
        case "child.sent": {
            const { callId, childDeliveryId: deliveryId, sessionId } = fact.data;
            const child = view.children[sessionId];
            if (child === undefined || child.deliveries?.some((sent) => sent.deliveryId === deliveryId))
                return;
            view.children[sessionId] = {
                ...child,
                deliveries: [...(child.deliveries ?? []), { callId, deliveryId }],
            };
            return;
        }
        case "data.emitted": {
            const { id, kind, value } = fact.data;
            if (typeof kind !== "string" || kind.length === 0)
                return;
            const scope = fact.scope;
            const existingData = view.data ?? [];
            const index = id === undefined
                ? -1
                : existingData.findIndex((row) => row.kind === kind && row.id === id && row.turnId === scope?.turnId);
            const prev = index === -1 ? undefined : existingData[index];
            const row = {
                introducedAt: prev?.introducedAt ?? introduced.introducedAt,
                startedAt: prev?.startedAt ?? introduced.startedAt,
                ...(id !== undefined && { id }),
                kind,
                ...(scope?.turnId !== undefined && { turnId: scope.turnId }),
                ...(scope?.taskId !== undefined && { taskId: scope.taskId }),
                ...(scope?.runId !== undefined && { runId: scope.runId }),
                ...(scope?.changeId !== undefined && { changeId: scope.changeId }),
                updatedAt: at.position,
                updatedAtTime: at.at,
                value,
            };
            const next = [...existingData];
            if (index === -1)
                next.push(row);
            else
                next[index] = row;
            view.data = next;
            return;
        }
        case "usage.recorded": {
            const { kind, owner, usage } = fact.data;
            if (usage === null || typeof usage !== "object")
                return;
            view.usage = addToTotals(view.usage, kind, usage);
            if (!isObject(owner))
                return;
            if ("runId" in owner) {
                const run = view.runs[owner.runId];
                if (run !== undefined)
                    view.runs[run.runId] = { ...run, usage: addUsage(run.usage, usage) };
            }
            else if ("callId" in owner) {
                const call = view.calls[owner.callId];
                if (call !== undefined) {
                    view.calls[call.callId] = { ...call, usage: addUsage(call.usage, usage) };
                }
            }
            return;
        }
    }
}
const LIFECYCLE = {
    "call.requested": { status: "requested", table: "calls" },
    "call.settled": { status: "settled", table: "calls" },
    "call.started": { from: "requested", status: "running", table: "calls" },
    "child.opened": { table: "children" },
    "content.completed": { table: "parts" },
    "context.settled": { status: "settled", table: "changes" },
    "context.started": { status: "running", table: "changes" },
    "delivery.admitted": { status: "admitted", table: "deliveries" },
    "delivery.consumed": {
        from: "admitted",
        omit: ["history"],
        status: "consumed",
        table: "deliveries",
    },
    "delivery.settled": { status: "settled", table: "deliveries" },
    "interaction.opened": { status: "open", table: "interactions" },
    "interaction.settled": { status: "settled", table: "interactions" },
    "model.requested": { status: "requested", table: "runs" },
    "model.settled": { status: "settled", table: "runs" },
    "model.started": { status: "running", table: "runs" },
    "response.admitted": { from: "submitted", status: "admitted", table: "responses" },
    "response.settled": { status: "settled", table: "responses" },
    "response.submitted": { status: "submitted", table: "responses" },
    "task.ended": { status: "ended", table: "tasks" },
    "task.started": { status: "running", table: "tasks" },
    "turn.settled": { rename: { cause: "endedBy" }, status: "settled", table: "turns" },
    "turn.started": { omit: ["trace"], status: "running", table: "turns" },
};
const FOLD_FIELDS = new Set([
    "introducedAt",
    "startedAt",
    "closedAt",
    "endedAt",
    "consumedAt",
    "step",
    "runs",
    "status",
]);
function foldLifecycle(view, fact, introduced, at) {
    const rule = LIFECYCLE[fact.type];
    if (rule === undefined)
        return false;
    const { idField, role } = FACT_CATALOG[fact.type];
    const rawData = fact.data;
    const omit = rule.omit;
    const rename = rule.rename;
    const data = Object.create(null);
    for (const key in rawData) {
        if (!Object.hasOwn(rawData, key))
            continue;
        if (FOLD_FIELDS.has(key) || (omit !== undefined && omit.includes(key)))
            continue;
        data[rename?.[key] ?? key] = rawData[key];
    }
    const id = data[idField];
    if (typeof id !== "string")
        return false;
    const rows = view[rule.table];
    const row = rows[id];
    const closed = (entry) => entry.status === "settled" || entry.status === "ended";
    if (rule.status !== undefined)
        data.status = rule.status;
    switch (role) {
        case "introduces":
        case "complete":
            if (row !== undefined)
                return false;
            rows[id] = { ...introduced, ...data };
            return true;
        case "updates":
            if (row === undefined || (rule.from !== undefined ? row.status !== rule.from : closed(row)))
                return false;
            rows[id] = { ...row, ...data };
            return true;
        case "terminal":
            if (row === undefined || closed(row) || typeof data.outcome !== "string")
                return false;
            rows[id] = { ...row, ...data, closedAt: at.position, endedAt: at.at };
            return true;
        default:
            return false;
    }
}
function foldSpecifics(view, previews, fact, at) {
    switch (fact.type) {
        case "delivery.consumed": {
            const row = view.deliveries[fact.data.deliveryId];
            view.deliveries[row.deliveryId] = { ...row, consumedAt: at.position };
            return;
        }
        case "turn.started":
            view.session = {
                ...view.session,
                latestTurnId: fact.data.turnId,
                turnCount: view.session.turnCount + 1,
            };
            delete view.selection;
            return;
        case "model.requested": {
            const { owner, runId } = fact.data;
            const turn = "turnId" in owner ? view.turns[owner.turnId] : undefined;
            if (turn === undefined)
                return;
            const step = turn.runs ?? 0;
            view.turns[turn.turnId] = { ...turn, runs: step + 1 };
            view.runs[runId] = { ...view.runs[runId], step };
            return;
        }
        case "model.settled": {
            const { outcome, runId } = fact.data;
            if (previews !== undefined)
                dropRunPreviews(view, previews, runId);
            if (outcome !== "abandoned")
                return;
            const owner = view.runs[runId]?.owner;
            const turn = owner !== undefined && "turnId" in owner ? view.turns[owner.turnId] : undefined;
            if (turn === undefined || turn.status === "settled")
                return;
            if (turn.reply?.some((id) => view.parts[id]?.runId === runId)) {
                const { reply: _dropped, ...rest } = turn;
                view.turns[turn.turnId] = rest;
            }
            return;
        }
        case "call.requested":
        case "call.settled":
            if (previews !== undefined)
                delete previews.calls[fact.data.callId];
            return;
        case "content.completed": {
            const { partId, phase, runId } = fact.data;
            if (previews !== undefined)
                delete previews.parts[partId];
            const runOwner = runId === undefined ? undefined : view.runs[runId]?.owner;
            const turnId = runId === undefined
                ? fact.scope?.turnId
                : runOwner !== undefined && "turnId" in runOwner
                    ? runOwner.turnId
                    : undefined;
            if (runId === undefined && turnId !== undefined)
                view.parts[partId] = { ...view.parts[partId], turnId };
            const turn = turnId === undefined ? undefined : view.turns[turnId];
            if (phase === "reply" && turn !== undefined && turn.status !== "settled") {
                const sameStep = (turn.reply ?? []).filter((id) => {
                    const part = view.parts[id];
                    return part !== undefined && part.runId === runId;
                });
                view.turns[turn.turnId] = { ...turn, reply: [...sameStep, partId] };
            }
            return;
        }
        case "task.started": {
            const callId = fact.data.startedBy.callId;
            const call = view.calls[callId];
            if (call !== undefined && call.status === "running" && call.taskId === undefined) {
                view.calls[callId] = { ...call, taskId: fact.data.taskId };
            }
            return;
        }
        case "context.settled": {
            const { outcome, selects } = fact.data;
            if (outcome === "completed" && "selects" in fact.data && selects !== undefined)
                view.selection = selects;
            return;
        }
    }
}
function foldProgress(view, previews, raw) {
    if (raw === null || typeof raw !== "object")
        return;
    const progress = raw;
    if (!isProgressType(progress.type) ||
        progress.data === null ||
        typeof progress.data !== "object") {
        return;
    }
    if (view.session.status === "ended")
        return;
    switch (progress.type) {
        case "content.delta": {
            const { delta, kind, partId } = progress.data;
            if (view.parts[partId] !== undefined || typeof delta !== "string")
                return;
            const preview = previews.parts[partId];
            if (preview !== undefined) {
                previews.parts[partId] = { ...preview, text: preview.text + delta };
            }
            else if (kind !== undefined) {
                const runId = progress.scope?.runId;
                if (runId !== undefined && view.runs[runId]?.status === "settled")
                    return;
                previews.parts[partId] = { kind, partId, runId, text: delta };
            }
            return;
        }
        case "call.input": {
            const { callId, delta, kind, name } = progress.data;
            if (view.calls[callId] !== undefined || typeof delta !== "string")
                return;
            const preview = previews.calls[callId];
            if (preview !== undefined) {
                previews.calls[callId] = { ...preview, input: preview.input + delta };
            }
            else if (name !== undefined) {
                const runId = progress.scope?.runId;
                if (runId !== undefined && view.runs[runId]?.status === "settled")
                    return;
                const announced = { callId, input: delta, name, runId };
                previews.calls[callId] = kind === undefined ? announced : { ...announced, kind };
            }
            return;
        }
        case "call.progress": {
            const { callId, output, label } = progress.data;
            const call = view.calls[callId];
            if (call === undefined || call.status === "settled")
                return;
            const preview = previews.calls[callId];
            previews.calls[callId] = {
                callId,
                input: preview?.input ?? "",
                name: call.capability.name,
                output,
                runId: "runId" in call.owner ? call.owner.runId : undefined,
                ...(label !== undefined && { label }),
            };
            return;
        }
    }
}
function dropRunPreviews(view, previews, runId) {
    for (const [partId, preview] of Object.entries(previews.parts)) {
        if (preview.runId === runId)
            delete previews.parts[partId];
    }
    for (const [callId, preview] of Object.entries(previews.calls)) {
        if (preview.runId === runId && view.calls[callId] === undefined)
            delete previews.calls[callId];
    }
}
function prune(view, keep) {
    const pinned = new Set();
    const pinPath = (start) => {
        const stack = start === undefined ? [] : [start];
        while (stack.length > 0) {
            const ref = stack.pop();
            const key = `${tableOf(ref.family)}:${ref.id}`;
            if (pinned.has(key))
                continue;
            pinned.add(key);
            const parent = parentOf(view, ref);
            if (parent !== undefined)
                stack.push(parent);
            const madeBy = ref.family === "call" ? refOf(view.calls[ref.id]?.owner) : undefined;
            if (madeBy !== undefined)
                stack.push(madeBy);
        }
    };
    for (const family of ["call", "run", "change", "interaction", "delivery"]) {
        const table = view[tableOf(family)];
        for (const id in table) {
            if (isOpen(view, { family, id }))
                pinPath({ family, id });
        }
    }
    for (const id in view.responses) {
        const row = view.responses[id];
        if (row.status === "settled")
            continue;
        pinPath({ family: "response", id: row.responseId });
        pinPath({ family: "delivery", id: row.deliveryId });
    }
    const turns = liveTurns(view);
    const latest = view.session.latestTurnId;
    for (const partId of (latest === undefined ? undefined : view.turns[latest]?.reply) ?? [])
        pinned.add(`parts:${partId}`);
    const retained = (family, id) => {
        const tableName = tableOf(family);
        if (pinned.has(`${tableName}:${id}`) || keep?.(tableName, id) === true)
            return true;
        const turnId = family === "part"
            ? undefined
            : family === "delivery"
                ? view.deliveries[id]?.turnId
                : turnOf(view, { family, id });
        return turnId !== undefined && turns.has(turnId);
    };
    const dropWhere = (family, rows, closed) => {
        for (const id in rows) {
            if (closed(rows[id]) && !retained(family, id))
                delete rows[id];
        }
    };
    const isSettled = (row) => row.status === "settled";
    dropWhere("delivery", view.deliveries, isSettled);
    dropWhere("turn", view.turns, isSettled);
    dropWhere("run", view.runs, isSettled);
    dropWhere("part", view.parts, () => true);
    dropWhere("call", view.calls, isSettled);
    dropWhere("task", view.tasks, (row) => row.status === "ended");
    dropWhere("interaction", view.interactions, isSettled);
    dropWhere("response", view.responses, isSettled);
    dropWhere("change", view.changes, isSettled);
    for (const id in view.children) {
        const row = view.children[id];
        const owner = "callId" in row.owner ? view.calls[row.owner.callId] : view.tasks[row.owner.taskId];
        if (owner === undefined)
            delete view.children[id];
        else if (row.deliveries !== undefined)
            view.children[id] = { ...row, deliveries: undefined };
    }
    for (const id in view.calls) {
        const row = view.calls[id];
        if (row.status === "settled" && !pinned.has(`calls:${row.callId}`))
            withholdLarge(view, row);
    }
    const dataRows = view.data ?? [];
    if (dataRows.length > 0) {
        const kept = dataRows.filter((row) => {
            const size = row.kind.length + (row.id?.length ?? 0) + (JSON.stringify(row.value)?.length ?? 0);
            if (size > MAX_KEPT_VALUE_LENGTH)
                return false;
            if (row.turnId !== undefined)
                return turns.has(row.turnId);
            return row.id !== undefined;
        });
        const sessionRows = kept.filter((row) => row.turnId === undefined);
        const turnRows = kept.filter((row) => row.turnId !== undefined);
        const retainLatest = (rows) => rows.length <= MAX_KEPT_DATA_ROWS
            ? new Set(rows)
            : new Set([...rows].sort((a, b) => a.updatedAt - b.updatedAt).slice(-MAX_KEPT_DATA_ROWS));
        if (sessionRows.length > MAX_KEPT_DATA_ROWS || turnRows.length > MAX_KEPT_DATA_ROWS) {
            const retainedSession = retainLatest(sessionRows);
            const retainedTurn = retainLatest(turnRows);
            view.data = kept.filter((row) => row.turnId === undefined ? retainedSession.has(row) : retainedTurn.has(row));
        }
        else {
            view.data = kept;
        }
    }
}
function liveTurns(view) {
    const turns = new Set();
    if (view.session.latestTurnId !== undefined)
        turns.add(view.session.latestTurnId);
    for (const id in view.calls) {
        const row = view.calls[id];
        if (row.status === "settled")
            continue;
        const turnId = turnOf(view, { family: "call", id: row.callId });
        if (turnId !== undefined)
            turns.add(turnId);
    }
    return turns;
}
const MAX_KEPT_VALUE_LENGTH = 16_384;
const MAX_KEPT_DATA_ROWS = 64;
const checkedSmallCalls = new WeakSet();
function withholdLarge(view, row) {
    if (checkedSmallCalls.has(row))
        return;
    const size = (value) => (value === undefined ? 0 : (JSON.stringify(value)?.length ?? 0));
    const inputSize = size(row.input);
    const outputSize = size(row.output);
    if (inputSize <= MAX_KEPT_VALUE_LENGTH && outputSize <= MAX_KEPT_VALUE_LENGTH) {
        checkedSmallCalls.add(row);
        return;
    }
    const { input, output, ...rest } = row;
    const next = { ...rest };
    if (inputSize <= MAX_KEPT_VALUE_LENGTH) {
        next.input = input;
    }
    else {
        next.inputRef = { size: inputSize, mediaType: "application/json" };
    }
    if (outputSize <= MAX_KEPT_VALUE_LENGTH) {
        if (output !== undefined)
            next.output = output;
    }
    else {
        next.outputRef = { size: outputSize, mediaType: "application/json" };
    }
    checkedSmallCalls.add(next);
    view.calls[row.callId] = next;
}
function addUsage(a, b) {
    if (a === undefined)
        return b;
    const sum = {
        cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
        cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
        inputTokens: a.inputTokens + b.inputTokens,
        outputTokens: a.outputTokens + b.outputTokens,
    };
    if (a.costUsd !== undefined || b.costUsd !== undefined) {
        sum.costUsd = (a.costUsd ?? 0) + (b.costUsd ?? 0);
    }
    return sum;
}
function addToTotals(totals, kind, usage) {
    return {
        byKind: dictionary({ ...totals.byKind, [kind]: addUsage(totals.byKind[kind], usage) }),
        total: addUsage(totals.total, usage),
    };
}
