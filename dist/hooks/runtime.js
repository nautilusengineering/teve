import { restoreTables, textOf, translator } from "../channels/deliver.js";
import { taskFact } from "../channels/task-facts.js";
import { carriedDynamicMemos } from "../dynamic-state.js";
import { dynamicMemos } from "../dynamic-step.js";
import { identified, samePrincipal } from "../interactions.js";
import { utf8Length } from "../shared.js";
import { EVENTS_TOPIC, MODEL_TOPIC, turnIdOf, } from "../types.js";
import { authoringEventTypes } from "../vendor/eve/protocol/session-events/authoring.js";
import { emptyPreviews, foldLine } from "../vendor/eve/protocol/session-projection/fold.js";
import { snapshotOf } from "../vendor/eve/protocol/session-projection/session-view.js";
import { assertHookForm, HOOK_CONTINUE_KEYS, } from "../vendor/eve/definitions/authoring/hook.js";
const VALID_EVENT_KEYS = new Set(["*", ...authoringEventTypes]);
const HOOK_TABLES_MAX_BYTES = 48 * 1024;
const HOOK_MEMOS_MAX_BYTES = 32 * 1024;
const HOOK_MEMO_REVISION = "hooks";
export function readHook(logicalPath, slug, value) {
    assertHookForm(value, logicalPath);
    const { events } = value;
    for (const [key, handler] of Object.entries(events)) {
        if (!VALID_EVENT_KEYS.has(key))
            throw new Error(`${logicalPath} has unknown hook event "${key}".`);
        if (handler !== undefined && typeof handler !== "function") {
            throw new Error(`${logicalPath} event handler "${key}" must be a function.`);
        }
    }
    return { slug, logicalPath, definition: value };
}
const errorMessage = (error) => (error instanceof Error ? error.message : String(error));
const hookSlugOfCancel = (id) => id?.startsWith("hook:") ? id.slice("hook:".length) : undefined;
const sourceNameOfChannel = (channel) => channel === null ? "direct" : channel.name ?? channel.kind;
const plainJsonCopy = (value) => JSON.parse(JSON.stringify(value));
function principalOfAuth(auth) {
    if (auth == null)
        return undefined;
    return { id: auth.principalId, type: auth.principalType, ...(auth.issuer !== undefined && { issuer: auth.issuer }) };
}
function sameCaller(left, right, fallback) {
    const a = left === undefined ? fallback : left;
    const b = right === undefined ? fallback : right;
    return (!identified(a) && !identified(b)) || samePrincipal(a, b);
}
function restorePreviews(saved) {
    const previews = emptyPreviews();
    if (typeof saved !== "object" || saved === null)
        return previews;
    const raw = saved;
    if (raw.calls && typeof raw.calls === "object")
        Object.assign(previews.calls, raw.calls);
    if (raw.parts && typeof raw.parts === "object")
        Object.assign(previews.parts, raw.parts);
    return previews;
}
/** Bound hook tables and memos so Temporal activity results and Continue-As-New stay well within payload limits. */
export function compactCursor(cursor) {
    let tables = cursor.tables;
    if (tables !== undefined && utf8Length(JSON.stringify(tables)) > HOOK_TABLES_MAX_BYTES) {
        const copy = plainJsonCopy(tables);
        for (const row of Object.values((copy.calls ?? {}))) {
            if (row.status === "settled") {
                delete row.output;
                delete row.input;
            }
        }
        for (const row of Object.values((copy.parts ?? {}))) {
            if (typeof row.value === "string" && row.value.length > 512)
                row.value = `${row.value.slice(0, 512)}…`;
            else if (typeof row.value === "object" && row.value !== null)
                delete row.value;
        }
        const openOnly = (table) => Object.fromEntries(Object.entries((table ?? {})).filter(([, row]) => row.status !== "settled"));
        tables = utf8Length(JSON.stringify(copy)) <= HOOK_TABLES_MAX_BYTES
            ? copy
            : {
                position: copy.position,
                session: copy.session,
                usage: copy.usage,
                calls: openOnly(copy.calls),
                changes: {},
                children: {},
                deliveries: openOnly(copy.deliveries),
                interactions: openOnly(copy.interactions),
                parts: {},
                responses: openOnly(copy.responses),
                runs: openOnly(copy.runs),
                tasks: {},
                turns: openOnly(copy.turns),
            };
    }
    const trimmedMemos = cursor.memos !== undefined && Object.keys(cursor.memos.entries).length > 0
        ? carriedDynamicMemos(cursor.memos, HOOK_MEMOS_MAX_BYTES)
        : undefined;
    return {
        offset: cursor.offset,
        line: cursor.line,
        turns: cursor.turns,
        events: cursor.events,
        ...(cursor.sessionStarted && { sessionStarted: true }),
        ...(cursor.cleared && { cleared: true }),
        ...(tables !== undefined && { tables }),
        ...(cursor.previews !== undefined && { previews: cursor.previews }),
        ...(trimmedMemos !== undefined && { memos: trimmedMemos }),
    };
}
/**
 * Translates raw Temporal stream items (`EVENTS_TOPIC` + `MODEL_TOPIC`) into eve `StoredLine`s
 * by layering session, delivery, and clear framing over `deliver.ts`'s shared `translator()`.
 */
export function createHookLineTranslator(options) {
    const { tables, turnId } = options;
    const channelSource = sourceNameOfChannel(options.channel);
    const scope = { turnId };
    let sessionStarted = options.sessionStarted;
    let cleared = options.cleared;
    let turnOpen = tables.turns[turnId] !== undefined && tables.turns[turnId].status !== "settled";
    let turns = options.turns;
    const deliveryById = new Map((options.deliveries ?? []).map((entry) => [entry.id, entry]));
    const openDeliveries = turnOpen
        ? Object.entries(tables.deliveries)
            .filter(([, row]) => row.status !== "settled" && row.turnId === turnId)
            .map(([id]) => id)
        : [];
    const answeredByMessage = new Set();
    const turnLines = translator({ sessionId: options.sessionId, turnId, channel: { name: channelSource, offset: 0 } }, tables, {
        modelEvents: true,
        model: options.model,
        cancelCause: (id) => {
            const hook = hookSlugOfCancel(id);
            return hook !== undefined ? { hook } : id !== undefined ? { deliveryId: id } : undefined;
        },
    });
    const commit = (atMs, ...facts) => ({
        at: new Date(atMs ?? Date.now()).toISOString(),
        facts,
    });
    const settleOpenDeliveries = (outcome) => openDeliveries.splice(0).map((deliveryId) => ({
        type: "delivery.settled",
        data: { deliveryId, outcome, turnId },
    }));
    const openingLinesForDeliveries = (deliveries, atMs) => {
        const out = [];
        if (!sessionStarted) {
            sessionStarted = true;
            out.push(commit(atMs, {
                type: "session.started",
                data: {
                    runtime: { agentId: options.agent, eveVersion: "teve" },
                    ...(options.parent !== undefined && {
                        parent: { sessionId: options.parent.sessionId, callId: options.parent.callId },
                    }),
                },
            }));
        }
        for (const delivery of deliveries) {
            const slugs = delivery.hookSlugs && delivery.hookSlugs.length > 0 ? delivery.hookSlugs : [undefined];
            const principal = principalOfAuth(delivery.auth);
            const facts = [];
            for (const [index, slug] of slugs.entries()) {
                const deliveryId = index === 0 ? delivery.id : `${delivery.id}:${slug}`;
                const source = slug === undefined ? { channel: channelSource } : { channel: channelSource, hook: slug };
                facts.push({ type: "delivery.admitted", data: { deliveryId, source, ...(principal !== undefined && { principal }) } });
                if (!turnOpen) {
                    const follows = turns > 0 && !cleared ? turnIdOf(turns - 1) : null;
                    cleared = false;
                    turnOpen = true;
                    facts.push({ type: "turn.started", scope, data: { turnId, cause: { deliveryId }, follows } });
                }
                facts.push({
                    type: "delivery.consumed",
                    scope,
                    data: { deliveryId, turnId, parts: [{ kind: "text", text: delivery.text }] },
                });
                openDeliveries.push(deliveryId);
            }
            if (facts.length > 0)
                out.push(commit(atMs, ...facts));
        }
        return out;
    };
    const translateItem = (item) => {
        if (item.topic === MODEL_TOPIC) {
            return turnOpen ? { lines: turnLines.lines(item).lines, ended: false } : { lines: [], ended: false };
        }
        if (item.topic !== EVENTS_TOPIC)
            return { lines: [], ended: false };
        const event = item.data;
        const atMs = event.at;
        if (event.type === "cancel.ignored") {
            return {
                lines: [commit(atMs, { type: "delivery.admitted", data: { deliveryId: event.id, source: { control: "cancel" } } }, { type: "delivery.settled", data: { deliveryId: event.id, outcome: "ignored" } })],
                ended: false,
            };
        }
        if (event.type === "message.user") {
            const deliveryId = event.id ?? `message_${item.offset}`;
            if (event.answers !== undefined)
                answeredByMessage.add(event.answers);
            const delivery = deliveryById.get(deliveryId) ?? { id: deliveryId, text: event.text, auth: options.auth.current };
            return { lines: openingLinesForDeliveries([delivery], atMs ?? Date.now()), ended: false };
        }
        if ((event.type === "context.started" || event.type === "context.settled") && event.kind === "clear") {
            const { changeId } = event;
            if (event.type === "context.started") {
                const facts = [];
                if (tables.deliveries[changeId] === undefined) {
                    facts.push({ type: "delivery.admitted", data: { deliveryId: changeId, source: { control: "clear" } } });
                }
                facts.push({ type: "context.started", data: { changeId, kind: "clear", cause: { deliveryId: changeId } } });
                return { lines: [commit(atMs, ...facts)], ended: false };
            }
            cleared = true;
            return {
                lines: [commit(atMs, { type: "context.settled", data: { changeId, kind: "clear", outcome: "completed", selects: null } }, { type: "delivery.settled", data: { deliveryId: changeId, outcome: "applied" } })],
                ended: false,
            };
        }
        if (!turnOpen) {
            if (event.type === "task.ended") {
                const fact = taskFact(event);
                if (fact !== undefined)
                    return { lines: [commit(atMs, fact)], ended: false };
            }
            return { lines: [], ended: false };
        }
        if (event.type === "call.progress") {
            return { lines: turnLines.lines(item).lines, ended: false };
        }
        const beforeFacts = [];
        if (event.type === "tool.result" &&
            tables.interactions[event.callId]?.status === "open" &&
            event.output?.status === "answered" &&
            !answeredByMessage.has(event.callId)) {
            const deliveryId = `answer_${event.callId}`;
            beforeFacts.push({ type: "delivery.admitted", data: { deliveryId, source: { channel: channelSource } } });
            openDeliveries.push(deliveryId);
        }
        if (event.type === "response.submitted" && tables.deliveries[event.deliveryId] === undefined) {
            beforeFacts.push({ type: "delivery.admitted", data: { deliveryId: event.deliveryId, source: { channel: channelSource } } }, { type: "delivery.consumed", scope, data: { deliveryId: event.deliveryId, turnId, parts: [] } });
        }
        const cancelHook = event.type === "turn.cancelled" ? hookSlugOfCancel(event.id) : undefined;
        if (cancelHook !== undefined)
            options.onHookCancel?.(cancelHook);
        if (event.type === "turn.cancelled" && event.id !== undefined && cancelHook === undefined) {
            beforeFacts.push({
                type: "delivery.admitted",
                data: { deliveryId: event.id, source: { control: event.clear ? "clear" : "cancel" } },
            });
        }
        const turnFacts = turnLines.lines(item).lines.flatMap((line) => ("facts" in line ? line.facts : []));
        const afterFacts = [];
        if (event.type === "response.settled") {
            const deliveryId = tables.responses[event.responseId]?.deliveryId;
            if (deliveryId !== undefined &&
                !Object.values(tables.responses).some((row) => row.deliveryId === deliveryId && row.responseId !== event.responseId && row.status !== "settled")) {
                afterFacts.push({ type: "delivery.settled", data: { deliveryId, outcome: "applied", turnId } });
            }
        }
        if (turnFacts.some((fact) => fact.type === "turn.paused")) {
            afterFacts.push(...settleOpenDeliveries("awaiting-input"));
        }
        let ended = false;
        if (event.type === "turn.end" || event.type === "turn.error" || event.type === "turn.cancelled") {
            afterFacts.push(...settleOpenDeliveries(event.type === "turn.error" ? "failed" : "handled"));
            if (event.type === "turn.cancelled" && event.id !== undefined && cancelHook === undefined && !event.clear) {
                afterFacts.push({ type: "delivery.settled", data: { deliveryId: event.id, outcome: "applied", turnId } });
            }
            turnOpen = false;
            turns += 1;
            ended = true;
        }
        const facts = [...beforeFacts, ...turnFacts, ...afterFacts];
        return { lines: facts.length > 0 ? [commit(atMs, ...facts)] : [], ended };
    };
    return {
        openingLinesForDeliveries,
        translateItem,
        state: () => ({ sessionStarted, cleared, turns }),
    };
}
function dynamicTurnOf(tables, turnId) {
    const id = turnId ?? tables.session.latestTurnId;
    if (id === undefined)
        return null;
    const row = tables.turns[id];
    if (row === undefined)
        return null;
    const input = [];
    for (const delivery of Object.values(tables.deliveries)) {
        if (delivery.turnId === id && delivery.parts !== undefined)
            input.push(...delivery.parts);
    }
    const status = row.status === "settled"
        ? "settled"
        : Object.values(tables.interactions).some((item) => item.status === "open")
            ? "paused"
            : "running";
    return { id, status, input };
}
async function dispatchHookLine(state, line, linePosition, duringTurn) {
    if (state.abortSignal.aborted)
        return;
    foldLine(state.tables, line, linePosition, { retention: "operational", previews: state.previews });
    const view = snapshotOf(state.tables, state.previews);
    const now = "at" in line ? new Date(line.at) : new Date();
    const invocations = [];
    if ("progress" in line) {
        const key = line.progress.type;
        for (const hook of state.hooks) {
            if (hook.definition.events[key] !== undefined) {
                invocations.push({ hook, key, event: line.progress, position: { line: linePosition, index: 0 } });
            }
        }
    }
    else {
        for (const [index, fact] of line.facts.entries()) {
            const key = fact.type;
            const position = { line: linePosition, index };
            for (const hook of state.hooks) {
                if (hook.definition.events[key] !== undefined)
                    invocations.push({ hook, key, event: fact, position });
            }
            for (const hook of state.hooks) {
                if (hook.definition.events["*"] !== undefined)
                    invocations.push({ hook, key: "*", event: fact, position });
            }
        }
    }
    for (const { hook, key, event, position } of invocations) {
        if (state.abortSignal.aborted)
            return;
        const handler = hook.definition.events[key];
        if (handler === undefined)
            continue;
        const hookId = `hook:${hook.slug}`;
        const memoScope = `${hookId}#${key}`;
        const idempotencyKey = `${state.sessionId}:${hookId}:${position.line}.${position.index}:${key}`;
        const memos = dynamicMemos(state.sessionId, HOOK_MEMO_REVISION, state.memos, state.abortSignal);
        let settled = false;
        const requestedCancels = [];
        const requestedEnds = [];
        const requestedContinuations = [];
        const assertOpen = (method) => {
            if (!settled)
                return;
            throw new Error(`Hook "${hook.logicalPath}" called ctx.${method}() after its handler settled. Await the work that calls it before the handler returns.`);
        };
        const cancel = (reason) => {
            assertOpen("cancel");
            requestedCancels.push(reason === undefined ? {} : { reason });
        };
        const end = (reason) => {
            assertOpen("end");
            if (event.type === "session.ended")
                return;
            requestedEnds.push(reason === undefined ? { hook: hook.slug } : { hook: hook.slug, reason });
        };
        const emitData = () => {
            assertOpen("emitData");
            throw new Error(`Hook "${hook.logicalPath}" called ctx.emitData(), which teve does not support yet.`);
        };
        const continueTurn = (message, options = {}) => {
            assertOpen("continue");
            const text = textOf(message).trim();
            if (text === "")
                throw new TypeError(`Hook "${hook.logicalPath}" called ctx.continue() without a message.`);
            if (event.type !== "turn.settled")
                return { queued: false, reason: "not-settled" };
            const settledTurn = event.data;
            const cancelledHere = settledTurn.outcome === "cancelled" && state.cancelledByHook === hook.slug;
            if (settledTurn.outcome !== "completed" && !cancelledHere)
                return { queued: false, reason: "not-completed" };
            const existing = [...state.continuations, ...requestedContinuations];
            if (existing.some((entry) => entry.slug === hook.slug))
                return { queued: false, reason: "already-queued" };
            if (existing.length > 0 && !sameCaller(existing[0].auth, options.auth, state.auth.current)) {
                return { queued: false, reason: "auth-conflict" };
            }
            requestedContinuations.push({
                slug: hook.slug,
                text,
                ...(options.context !== undefined && { context: options.context }),
                ...(options.auth !== undefined && { auth: options.auth }),
            });
            return { queued: true };
        };
        const baseCtx = {
            session: {
                id: state.sessionId,
                auth: state.auth,
                turn: state.turn ?? { id: "", sequence: 0 },
                ...(state.parent !== undefined && { parent: state.parent }),
            },
            agent: { name: state.agent },
            channel: state.channel,
            position,
            view,
            turn: dynamicTurnOf(state.tables, state.turn?.id),
            now,
            occurrence: { idempotencyKey, abortSignal: state.abortSignal },
            memo: memos.memo(memoScope),
            getSandbox: state.getSandbox ?? (() => Promise.reject(new Error("This agent has no sandbox."))),
            cancel,
            end,
            emitData,
        };
        const ctx = (HOOK_CONTINUE_KEYS[key] ? { ...baseCtx, continue: continueTurn } : baseCtx);
        try {
            await handler(event, ctx);
            settled = true;
            if (state.abortSignal.aborted)
                return;
            // Apply queued commands only after the handler succeeds without throwing.
            if (requestedEnds.length > 0 && state.end === undefined) {
                state.end = requestedEnds[0];
                if (duringTurn && state.turn !== null && event.type !== "turn.settled") {
                    await state.onAction?.({
                        type: "end",
                        turnId: state.turn.id,
                        hook: hook.slug,
                        ...(state.end.reason !== undefined && { reason: state.end.reason }),
                    });
                }
            }
            else if (requestedCancels.length > 0 && state.cancel === undefined) {
                const first = requestedCancels[0];
                state.cancel = { hook: hook.slug, ...(first.reason !== undefined && { reason: first.reason }) };
                if (duringTurn && state.turn !== null && event.type !== "turn.settled") {
                    await state.onAction?.({
                        type: "cancel",
                        turnId: state.turn.id,
                        hook: hook.slug,
                        ...(first.reason !== undefined && { reason: first.reason }),
                    });
                }
            }
            if (requestedContinuations.length > 0)
                state.continuations.push(...requestedContinuations);
        }
        catch (error) {
            settled = true;
            if (state.abortSignal.aborted)
                return;
            const message = errorMessage(error);
            if (state.allowTurnErrors && state.error === undefined) {
                const isDuring = duringTurn && event.type !== "turn.settled";
                state.error = { hook: hook.slug, message, duringTurn: isDuring };
                if (isDuring && state.turn !== null) {
                    await state.onAction?.({ type: "fail", turnId: state.turn.id, hook: hook.slug, message });
                }
            }
        }
        finally {
            settled = true;
            // Preserve prior memo entries across events so handlers on later facts keep earlier lookups.
            const used = memos.forSource(memoScope);
            if (Object.keys(used).length > 0) {
                state.memos = { revision: HOOK_MEMO_REVISION, entries: { ...state.memos.entries, ...used } };
            }
            memos.close();
        }
    }
}
const restoreMemoBank = (saved) => ({
    revision: HOOK_MEMO_REVISION,
    entries: saved?.revision === HOOK_MEMO_REVISION ? { ...saved.entries } : {},
});
export async function runHookLinesSegment(hooks, sessionId, channel, input, abortSignal) {
    const tables = restoreTables(input.cursor.tables);
    const runner = {
        hooks,
        agent: input.agent,
        sessionId,
        turn: input.kind === "opening" ? { id: input.turnId, sequence: input.sequence } : null,
        auth: input.auth,
        channel,
        parent: input.parent,
        tables,
        previews: emptyPreviews(),
        memos: restoreMemoBank(input.cursor.memos),
        abortSignal,
        allowTurnErrors: input.kind === "opening",
        continuations: [],
    };
    let linePos = input.cursor.line;
    let offset = input.cursor.offset;
    let sessionStarted = input.cursor.sessionStarted === true;
    let cleared = input.cursor.cleared === true;
    let turns = input.cursor.turns;
    const at = new Date(input.now).toISOString();
    let lines;
    if (input.kind === "opening") {
        const lineTranslator = createHookLineTranslator({
            agent: input.agent,
            sessionId,
            turnId: input.turnId,
            turns: input.cursor.turns,
            model: input.model,
            channel,
            auth: input.auth,
            parent: input.parent,
            tables,
            sessionStarted,
            cleared,
        });
        lines = lineTranslator.openingLinesForDeliveries(input.deliveries, input.now);
        const st = lineTranslator.state();
        sessionStarted = st.sessionStarted;
        cleared = st.cleared;
        turns = st.turns;
        offset = input.afterOffset;
    }
    else if (input.kind === "clear") {
        const alreadyAdmitted = tables.deliveries[input.changeId] !== undefined;
        lines = [
            {
                at,
                facts: [
                    ...(!alreadyAdmitted ? [{ type: "delivery.admitted", data: { deliveryId: input.changeId, source: { control: "clear" } } }] : []),
                    { type: "context.started", data: { changeId: input.changeId, kind: "clear", cause: { deliveryId: input.changeId } } },
                ],
            },
            {
                at,
                facts: [
                    { type: "context.settled", data: { changeId: input.changeId, kind: "clear", outcome: "completed", selects: null } },
                    { type: "delivery.settled", data: { deliveryId: input.changeId, outcome: "applied" } },
                ],
            },
        ];
        cleared = true;
        offset = input.afterOffset;
    }
    else {
        lines = [{
                at,
                facts: [{
                        type: "session.ended",
                        data: {
                            outcome: input.outcome,
                            ...(input.cause !== undefined && { cause: input.cause }),
                            ...(input.error !== undefined && { error: input.error }),
                        },
                    }],
            }];
    }
    for (const line of lines) {
        if (abortSignal.aborted)
            break;
        await dispatchHookLine(runner, line, linePos, input.kind === "opening");
        linePos += 1;
    }
    return {
        cursor: compactCursor({
            offset,
            line: linePos,
            turns,
            events: input.cursor.events,
            ...(sessionStarted && { sessionStarted: true }),
            ...(cleared && { cleared: true }),
            tables: plainJsonCopy(tables),
            memos: runner.memos,
        }),
        ...(runner.cancel !== undefined && { cancel: runner.cancel }),
        ...(runner.end !== undefined && { end: runner.end }),
        ...(runner.error !== undefined && { error: { hook: runner.error.hook, message: runner.error.message } }),
    };
}
export async function runTurnHooksSegment(hooks, sessionId, channel, input, items, options) {
    const baseCursor = options.prior?.cursor ?? input.cursor;
    const tables = restoreTables(baseCursor.tables);
    const previews = restorePreviews(baseCursor.previews);
    let linePos = baseCursor.line;
    const runner = {
        hooks,
        agent: input.agent,
        sessionId,
        turn: { id: input.turnId, sequence: input.sequence },
        auth: input.auth,
        channel,
        parent: input.parent,
        tables,
        previews,
        memos: restoreMemoBank(baseCursor.memos),
        abortSignal: options.abortSignal,
        onAction: options.onAction,
        allowTurnErrors: true,
        cancel: options.prior?.cancel,
        end: options.prior?.end,
        continuations: [...(options.prior?.continuations ?? [])],
        error: options.prior?.error,
    };
    const lineTranslator = createHookLineTranslator({
        agent: input.agent,
        sessionId,
        turnId: input.turnId,
        turns: baseCursor.turns,
        model: input.model,
        channel,
        auth: input.auth,
        parent: input.parent,
        tables,
        sessionStarted: baseCursor.sessionStarted === true,
        cleared: baseCursor.cleared === true,
        deliveries: input.deliveries,
        onHookCancel: (slug) => {
            runner.cancelledByHook = slug;
        },
    });
    const snapshotCursor = (offset, includePreviews) => {
        const st = lineTranslator.state();
        return compactCursor({
            offset,
            line: linePos,
            turns: st.turns,
            events: baseCursor.events,
            ...(st.sessionStarted && { sessionStarted: true }),
            ...(st.cleared && { cleared: true }),
            tables: plainJsonCopy(tables),
            ...(includePreviews && { previews: plainJsonCopy(previews) }),
            memos: runner.memos,
        });
    };
    let offset = baseCursor.offset;
    let ended = false;
    for await (const item of items) {
        if (options.abortSignal.aborted)
            break;
        const result = lineTranslator.translateItem(item);
        for (const line of result.lines) {
            if (options.abortSignal.aborted)
                break;
            await dispatchHookLine(runner, line, linePos, true);
            linePos += 1;
        }
        if (options.abortSignal.aborted)
            break;
        offset = item.offset + 1;
        ended = result.ended;
        options.checkpoint?.({
            cursor: snapshotCursor(offset, !ended),
            ...(runner.cancel !== undefined && { cancel: runner.cancel }),
            ...(runner.end !== undefined && { end: runner.end }),
            continuations: runner.continuations,
            ...(runner.error !== undefined && { error: runner.error }),
        });
        if (ended)
            break;
    }
    if (options.abortSignal.aborted) {
        throw options.abortSignal.reason instanceof Error
            ? options.abortSignal.reason
            : new Error("Hook stream aborted.");
    }
    if (!ended) {
        throw new Error("Hook stream ended before the turn settled.");
    }
    return {
        cursor: snapshotCursor(offset, false),
        continuations: runner.end !== undefined ? [] : runner.continuations,
        ...(runner.cancel !== undefined && { cancel: runner.cancel }),
        ...(runner.end !== undefined && { end: runner.end }),
        ...(runner.error !== undefined && { error: runner.error }),
    };
}
