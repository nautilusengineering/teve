import { taskFact } from "./task-facts.js";
import { assertJsonBudget, DynamicDefinitionError, plainJson } from "../dynamic-step.js";
import { MODEL_RESTART, MODEL_TOPIC } from "../types.js";
import { emptySessionView, foldLine } from "../vendor/eve/protocol/session-projection/fold.js";
import { snapshotOf } from "../vendor/eve/protocol/session-projection/session-view.js";
const HANDLER_TIMEOUT_MS = 60_000;
export const textOf = (message) => typeof message === "string"
    ? message
    : (message ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
const sessionOf = (input, auth) => ({
    id: input.sessionId,
    auth: { current: auth, initiator: input.reply === undefined ? auth : input.reply.initiator },
    turn: { id: input.turnId, sequence: 0 },
});
/** eve's tables use objects with no prototype. JSON gives them one back, so this takes it away again. */
export function restoreTables(saved) {
    const tables = emptySessionView();
    if (typeof saved !== "object" || saved === null)
        return tables;
    for (const [name, value] of Object.entries(saved)) {
        if (name === "usage" && typeof value === "object" && value !== null) {
            const savedUsage = value;
            tables.usage = {
                total: savedUsage.total ?? tables.usage.total,
                byKind: Object.assign(Object.create(null), savedUsage.byKind ?? {}),
            };
            continue;
        }
        const empty = tables[name];
        tables[name] =
            typeof empty === "object" && empty !== null && Object.getPrototypeOf(empty) === null
                ? Object.assign(Object.create(null), value)
                : value;
    }
    return tables;
}
const initialState = (definition) => structuredClone((definition.state ?? {}));
async function channelContext(definition, state, session) {
    const context = { ...definition.context?.(state, { session }), state, session };
    // A Chat SDK bot connects its adapters on its first webhook. A worker that
    // restarted has served no webhook, so connect them here.
    await context.bot?.initialize?.();
    return context;
}
export function projectDynamicChannel(definition, channel, scheduled) {
    if (channel === undefined)
        return { name: null, kind: scheduled ? "schedule" : "unknown", metadata: {} };
    const raw = definition?.metadata?.(channel.state ?? definition.state ?? {}) ?? {};
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        throw new DynamicDefinitionError("Dynamic channel metadata must be a JSON object.");
    }
    const { audience: _audience, credentials: _credentials, ...projected } = raw;
    const metadata = plainJson(projected, "Dynamic channel metadata");
    assertJsonBudget(metadata, 32 * 1024, "Dynamic channel metadata");
    const kind = channel.name === "eve" && definition === undefined ? "http" : `channel:${channel.name}`;
    return { name: channel.name, kind, metadata };
}
export async function receiveDelivery(definition, input) {
    const state = {
        ...(input.channel.state ?? initialState(definition)),
        ...input.delivery.state,
    };
    const context = await channelContext(definition, state, sessionOf(input, input.auth));
    const replacement = await definition.deliver?.(input.delivery, context);
    const delivered = (replacement ?? input.delivery);
    const events = definition.events;
    return {
        state,
        ...(events?.["interaction.opened"] || events?.["turn.paused"] || events?.committed ? { requestInput: true } : {}),
        ...(delivered.message !== undefined ? { message: textOf(delivered.message) } : {}),
    };
}
function modelUsageOf(part) {
    if (part === undefined)
        return undefined;
    const inputTokens = part.inputTokens?.total ?? 0;
    const outputTokens = part.outputTokens?.total ?? 0;
    const cacheReadTokens = part.inputTokens?.cacheRead ?? 0;
    const cacheWriteTokens = part.inputTokens?.cacheWrite ?? 0;
    if (inputTokens === 0 && outputTokens === 0 && cacheReadTokens === 0 && cacheWriteTokens === 0)
        return undefined;
    return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens };
}
export function translator(input, tables, options) {
    const { turnId } = input;
    const scope = { turnId };
    const modelEvents = options?.modelEvents === true;
    let published;
    const commit = (...facts) => ({
        at: new Date(published ?? Date.now()).toISOString(),
        facts,
    });
    let step = 0;
    let runOpen = false;
    // The attempt of the next run: 0, or one more than the run that a restart abandoned.
    let attempt = 0;
    let currentModelId = options?.model ?? "unknown";
    let parts = new Map();
    let reasoningParts = new Map();
    // The parts of attempts that started over. The retry's text parts take their part IDs in order.
    let restarted = [];
    // Readers show a dead attempt's text in these parts until a fact completes them.
    const retired = new Set();
    // A model call finished. A retry can still replace it, so what its finish completes waits for what comes next.
    let finished;
    let begun = input.begins === undefined;
    const startedTasks = new Map();
    const runId = () => `${turnId}:run_${step}`;
    const ensureRunFacts = () => {
        if (!modelEvents || runOpen)
            return [];
        runOpen = true;
        const id = runId();
        const runScope = { turnId, runId: id };
        return [
            { type: "model.requested", scope: runScope, data: { runId: id, owner: { turnId } } },
            { type: "model.started", scope: runScope, data: { runId: id, modelId: currentModelId, attempt } },
        ];
    };
    const completedParts = (entries, kind, phase, extra) => {
        const partScope = extra?.runId !== undefined ? { turnId, runId: extra.runId } : scope;
        return [...entries]
            .filter((part) => part.text !== "")
            .map((part) => ({
            type: "content.completed",
            scope: partScope,
            data: {
                partId: part.partId,
                kind,
                value: part.text,
                phase,
                ...(extra?.runId !== undefined && { runId: extra.runId }),
                ...(extra?.interrupted && { interrupted: true }),
            },
        }));
    };
    // The next delivery knows nothing of the retired parts, so whatever ends or pauses this one completes them, with the
    // text the retry streamed into them. A reply holds its step's whole text, so beside one they end empty.
    const retire = (reply = []) => {
        const streamed = new Map([...parts.values()].map(({ partId, text }) => [partId, text]));
        const facts = [...retired]
            .filter((partId) => !reply.includes(partId))
            .map((partId) => {
            const value = reply.length > 0 ? "" : (streamed.get(partId) ?? "");
            return { type: "content.completed", scope, data: { partId, kind: "text", value, phase: "narration" } };
        });
        retired.clear();
        return facts;
    };
    const flushInterrupted = (outcome, error) => {
        const facts = [];
        const reply = [];
        const activeRun = runOpen ? runId() : undefined;
        if (activeRun !== undefined) {
            facts.push(...completedParts(reasoningParts.values(), "reasoning", "narration", { runId: activeRun, interrupted: true }));
        }
        const textFacts = completedParts(parts.values(), "text", "reply", {
            ...(activeRun !== undefined && { runId: activeRun }),
            interrupted: true,
        });
        for (const fact of textFacts) {
            if (fact.type === "content.completed")
                reply.push(fact.data.partId);
        }
        facts.push(...textFacts);
        reasoningParts = new Map();
        parts = new Map();
        if (activeRun !== undefined) {
            facts.push({
                type: "model.settled",
                scope: { turnId, runId: activeRun },
                data: { runId: activeRun, outcome, ...(error !== undefined && { error }) },
            });
            runOpen = false;
            attempt = 0;
        }
        return { facts, reply };
    };
    const openTurnWork = (interactionReason, callReason) => {
        const waited = Object.values(tables.interactions).filter((row) => row.status === "open");
        const ran = Object.values(tables.calls).filter((row) => row.status !== "settled" && "turnId" in row.owner && row.owner.turnId === turnId);
        return [
            ...waited.map((row) => ({
                type: "interaction.settled",
                scope,
                data: { interactionId: row.interactionId, outcome: "interrupted", reason: interactionReason },
            })),
            ...ran.map((row) => ({
                type: "call.settled",
                scope,
                data: { callId: row.callId, outcome: "interrupted", reason: callReason },
            })),
        ];
    };
    const settleQuestion = (callId, output, failed) => {
        const row = tables.interactions[callId];
        if (row === undefined || row.status !== "open")
            return [];
        const answer = output?.status === "answered"
            ? output.answer
            : undefined;
        const option = row.request.options?.find((candidate) => candidate.id === answer || candidate.label === answer);
        return [
            {
                type: "interaction.settled",
                scope,
                data: answer !== undefined
                    ? { interactionId: callId, outcome: "accepted", response: option ? { optionId: option.id } : { text: answer } }
                    : failed !== undefined
                        ? { interactionId: callId, outcome: "failed", reason: failed }
                        : { interactionId: callId, outcome: "withdrawn", reason: "superseded-by-message" },
            },
        ];
    };
    const endStep = () => {
        const part = finished;
        if (part === undefined)
            return [];
        finished = undefined;
        const reason = typeof part.finishReason === "string" ? part.finishReason : part.finishReason?.unified;
        if (!modelEvents) {
            if (reason !== "tool-calls")
                return [];
            const facts = completedParts(parts.values(), "text", "narration");
            for (const { partId } of parts.values())
                retired.delete(partId);
            parts = new Map();
            restarted = [];
            step += 1;
            return facts.length > 0 ? [commit(...facts)] : [];
        }
        const id = runId();
        const runScope = { turnId, runId: id };
        const facts = [
            ...ensureRunFacts(),
            ...completedParts(reasoningParts.values(), "reasoning", "narration", { runId: id }),
        ];
        if (reason === "tool-calls") {
            facts.push(...completedParts(parts.values(), "text", "narration", { runId: id }));
            parts = new Map();
        }
        facts.push({
            type: "model.settled",
            scope: runScope,
            data: { runId: id, outcome: "completed", finishReason: reason ?? "stop" },
        });
        const usage = modelUsageOf(part.usage);
        if (usage !== undefined) {
            facts.push({ type: "usage.recorded", scope: runScope, data: { owner: { runId: id }, kind: "model", usage } });
        }
        reasoningParts = new Map();
        runOpen = false;
        attempt = 0;
        step += 1;
        return [commit(...facts)];
    };
    // A channel's retry keeps the dead attempt's part IDs, also from a provider that gives each attempt new ones, such as
    // OpenAI's Responses API. A chat thread then edits its message to the retry's text instead of keeping two. Hooks
    // read eve's run facts instead: the dead attempt's run settles abandoned, which drops its previews, and the retry
    // starts a new run with new part IDs, whose attempt continues the count.
    const restart = () => {
        finished = undefined;
        if (modelEvents) {
            parts = new Map();
            reasoningParts = new Map();
            if (!runOpen)
                return [];
            const id = runId();
            runOpen = false;
            attempt += 1;
            step += 1;
            return [commit({ type: "model.settled", scope: { turnId, runId: id }, data: { runId: id, outcome: "abandoned" } })];
        }
        restarted = [...parts.values(), ...restarted].map(({ partId }) => ({ partId, text: "", announced: true }));
        for (const { partId } of restarted)
            retired.add(partId);
        parts = new Map();
        return [];
    };
    const modelDecoder = new TextDecoder();
    const lines = (item) => {
        published = item.topic === MODEL_TOPIC ? undefined : item.data.at;
        if (item.topic === MODEL_TOPIC && !begun)
            return { lines: [], ends: false };
        const part = item.topic === MODEL_TOPIC ? JSON.parse(modelDecoder.decode(item.data)) : undefined;
        if (part?.type === MODEL_RESTART)
            return { lines: restart(), ends: false };
        // A failed attempt can stream an error after its finish, and its retry publishes its restart before its other
        // parts, so any other part or event keeps a finished call. A Claude Code turn can stream several model messages
        // with no stream-start or event between them.
        const ended = part?.type === "error" ? [] : endStep();
        const next = part === undefined ? eventLines(item.data) : modelLines(part);
        if (next.ends && input.reply !== undefined) {
            const outcome = item.data.type === "turn.error" ? "failed" : "handled";
            next.lines.push(commit({ type: "delivery.settled", data: { deliveryId: turnId, turnId, outcome } }));
        }
        return ended.length === 0 ? next : { lines: [...ended, ...next.lines], ends: next.ends };
    };
    const modelLines = (part) => {
        if (modelEvents && part.type === "response-metadata" && typeof part.modelId === "string" && part.modelId !== "") {
            currentModelId = part.modelId;
            return { lines: [], ends: false };
        }
        if (modelEvents && (part.type === "text-start" || part.type === "reasoning-start")) {
            const intro = ensureRunFacts();
            return { lines: intro.length > 0 ? [commit(...intro)] : [], ends: false };
        }
        if ((part.type === "text-delta" || (modelEvents && part.type === "reasoning-delta")) && part.id !== undefined && part.delta) {
            const isReasoning = part.type === "reasoning-delta";
            const intro = ensureRunFacts();
            const map = isReasoning ? reasoningParts : parts;
            const known = map.get(part.id) ?? (isReasoning ? undefined : restarted.shift());
            const entry = known ?? { partId: `${turnId}:${step}:${isReasoning ? "r:" : ""}${part.id}`, text: "", announced: false };
            entry.text += part.delta;
            map.set(part.id, entry);
            if (intro.length > 0)
                return { lines: [commit(...intro)], ends: false };
            const deltaScope = modelEvents ? { turnId, runId: runId() } : scope;
            const kind = isReasoning ? "reasoning" : "text";
            const first = !entry.announced;
            const delta = first ? entry.text : part.delta;
            entry.announced = true;
            const data = { partId: entry.partId, delta, ...(first && { kind }) };
            return { lines: [{ progress: { type: "content.delta", scope: deltaScope, data } }], ends: false };
        }
        if (part.type === "finish")
            finished = part;
        return { lines: [], ends: false };
    };
    const eventLines = (event) => {
        if (!begun) {
            if ((event.type !== "message.user" && event.type !== "message.reply") ||
                event.id === undefined || !input.begins?.includes(event.id)) {
                return { lines: [], ends: false };
            }
            begun = true;
            const started = {
                type: "turn.started",
                scope,
                data: { turnId, cause: { deliveryId: event.id }, follows: null, ...(event.type === "message.user" && event.metadata !== undefined && { metadata: event.metadata }) },
            };
            if (event.type === "message.reply") {
                const deliveryId = event.id;
                return {
                    lines: [commit({ type: "delivery.admitted", data: { deliveryId, source: { channel: input.channel.name }, reply: true } }, started, { type: "delivery.consumed", scope, data: { deliveryId, turnId, parts: [] } })],
                    ends: false,
                };
            }
            return { lines: [commit(started)], ends: false };
        }
        const taskId = event.type === "child.opened" ? startedTasks.get(event.owner.callId) : undefined;
        const fact = taskFact(event, taskId === undefined ? scope : { ...scope, taskId });
        if (fact !== undefined) {
            if (event.type === "call.started" && event.taskId !== undefined)
                startedTasks.set(event.callId, event.taskId);
            return { lines: [commit(fact)], ends: false };
        }
        switch (event.type) {
            case "call.requested":
            case "call.started":
            case "call.settled":
            case "interaction.opened":
            case "interaction.settled":
            case "response.submitted":
            case "response.admitted":
            case "response.settled":
            case "turn.paused": {
                const { type, at: _at, ...data } = event;
                const paused = type === "turn.paused";
                return { lines: [commit(...(paused ? retire() : []), { type, scope, data })], ends: paused };
            }
            case "call.progress": {
                const { callId, output, label } = event;
                const data = { callId, output: output, ...(label !== undefined && { label }) };
                return { lines: [{ progress: { type: "call.progress", scope, data } }], ends: false };
            }
            case "tool.call":
                if (event.channelProjected)
                    return { lines: [], ends: false };
                return {
                    lines: [
                        commit({
                            type: "call.requested",
                            scope,
                            data: {
                                callId: event.callId,
                                owner: { turnId },
                                capability: { kind: "tool", name: event.tool, ...(event.hidden && { hidden: true }) },
                                input: event.input,
                            },
                        }, ...(event.delegated ? [] : [{ type: "call.started", scope, data: { callId: event.callId } }])),
                    ],
                    ends: false,
                };
            case "question.asked": {
                const interactionId = event.interactionId ?? event.callId;
                return {
                    lines: [
                        commit({
                            type: "interaction.opened",
                            scope,
                            data: {
                                interactionId,
                                subject: { callId: event.callId },
                                request: { kind: "question", ...event.question },
                            },
                        }, ...retire(), { type: "turn.paused", scope, data: { turnId, awaiting: [{ interactionId }] } }),
                    ],
                    ends: true,
                };
            }
            case "signin.asked": {
                const { type: _type, attemptId, name, callId: _call, tool: _tool, principalId, ...challenge } = event;
                return {
                    lines: [
                        commit({
                            type: "interaction.opened",
                            scope,
                            data: {
                                interactionId: attemptId,
                                subject: { turnId },
                                request: {
                                    kind: "sign-in",
                                    prompt: event.instructions ?? `Authorization required for ${name}`,
                                    ...(event.url !== undefined && { link: { url: event.url } }),
                                    signIn: { name, ...challenge },
                                },
                                ...(principalId !== undefined && { audience: { principalIds: [principalId] } }),
                            },
                        }, ...retire(), { type: "turn.paused", scope, data: { turnId, awaiting: [{ interactionId: attemptId }] } }),
                    ],
                    ends: true,
                };
            }
            case "signin.settled": {
                if (tables.interactions[event.attemptId]?.status !== "open")
                    return { lines: [], ends: false };
                const { attemptId: interactionId, outcome, reason } = event;
                const data = { interactionId, outcome, ...(reason !== undefined && { reason }) };
                return { lines: [commit({ type: "interaction.settled", scope, data })], ends: false };
            }
            case "tool.result":
                if (event.channelProjected || startedTasks.has(event.callId))
                    return { lines: [], ends: false };
                return {
                    lines: [
                        commit(...settleQuestion(event.callId, event.output), {
                            type: "call.settled",
                            scope,
                            data: {
                                callId: event.callId, outcome: "completed", output: event.output,
                                ...(event.label !== undefined && { label: event.label }),
                            },
                        }),
                    ],
                    ends: false,
                };
            case "tool.error": {
                if (event.channelProjected || startedTasks.has(event.callId))
                    return { lines: [], ends: false };
                const error = { code: "TOOL_FAILED", message: event.message };
                return {
                    lines: [
                        commit(...settleQuestion(event.callId, undefined, event.message), {
                            type: "call.settled",
                            scope,
                            data: { callId: event.callId, outcome: "failed", error },
                        }),
                    ],
                    ends: false,
                };
            }
            case "turn.end": {
                const facts = [];
                if (modelEvents && runOpen) {
                    const id = runId();
                    facts.push({ type: "model.settled", scope: { turnId, runId: id }, data: { runId: id, outcome: "completed" } });
                    runOpen = false;
                    attempt = 0;
                }
                const reply = [];
                if (modelEvents && event.data !== undefined) {
                    const partId = `${turnId}:${step}:result`;
                    reply.push(partId);
                    facts.push({
                        type: "content.completed",
                        scope,
                        data: { partId, kind: "result", value: event.data, phase: "reply" },
                    });
                }
                else if (event.text !== "") {
                    // The reply takes its text from the session, not from the pieces that streamed. A
                    // retry of this activity starts in the middle of the stream and still posts all of it.
                    const partId = [...parts.values()].at(-1)?.partId ?? `${turnId}:${step}:reply`;
                    reply.push(partId);
                    facts.push({
                        type: "content.completed",
                        scope,
                        data: { partId, kind: "text", value: event.text, phase: "reply" },
                    });
                }
                facts.push(...retire(reply), { type: "turn.settled", scope, data: { turnId, outcome: "completed", reply } });
                return { lines: [commit(...facts)], ends: true };
            }
            case "turn.error": {
                const error = event.error ?? { code: event.code ?? "TURN_FAILED", message: event.message };
                const settled = event.error === undefined
                    ? { turnId, outcome: "failed", error }
                    : { turnId, outcome: "cancelled" };
                if (!modelEvents) {
                    const facts = options?.deliverSessionFailure && event.error
                        ? [{ type: "session.ended", data: { outcome: "failed", cause: { turnId }, error } }]
                        : [];
                    return {
                        lines: [commit(...retire(), { type: "turn.settled", scope, data: settled }, ...facts)],
                        ends: true,
                    };
                }
                const { facts, reply } = flushInterrupted("failed", error);
                facts.push(...openTurnWork("Turn failed.", "turn-failed"), { type: "turn.settled", scope, data: { ...settled, ...(reply.length > 0 && { reply }) } });
                return { lines: [commit(...facts)], ends: true };
            }
            case "turn.cancelled": {
                const flushed = modelEvents ? flushInterrupted("interrupted") : { facts: [], reply: [] };
                const cause = options?.cancelCause
                    ? options.cancelCause(event.id)
                    : event.id !== undefined
                        ? { deliveryId: event.id }
                        : undefined;
                return {
                    lines: [
                        commit(...flushed.facts, ...openTurnWork("Cancelled.", "turn-cancelled"), ...retire(), {
                            type: "turn.settled",
                            scope,
                            data: {
                                turnId,
                                outcome: "cancelled",
                                ...(cause !== undefined && { cause }),
                                ...(flushed.reply.length > 0 && { reply: flushed.reply }),
                            },
                        }),
                    ],
                    ends: true,
                };
            }
            default:
                return { lines: [], ends: false };
        }
    };
    return { lines };
}
export async function* sessionEvents(input, items) {
    const tables = restoreTables(input.channel.tables);
    const translate = translator(input, tables);
    for await (const item of items) {
        const { lines, ends } = translate.lines(item);
        for (const line of lines) {
            foldLine(tables, line, tables.position);
            if ("progress" in line)
                yield line.progress;
            else
                yield* line.facts;
        }
        if (ends)
            return;
    }
}
export async function deliverSegment(definition, input, items, checkpoint = () => undefined) {
    const state = input.channel.state ?? initialState(definition);
    const tables = restoreTables(input.channel.tables);
    const session = sessionOf(input, input.channel.auth ?? null);
    const channel = await channelContext(definition, state, session);
    const translate = translator(input, tables, { deliverSessionFailure: true });
    const events = (definition.events ?? {});
    const background = [];
    const within = async (work, name) => {
        let timer;
        const late = new Promise((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error(`The channel's handler for ${name} took more than ${HANDLER_TIMEOUT_MS / 1000} seconds.`)), HANDLER_TIMEOUT_MS);
        });
        try {
            await Promise.race([work, late]);
        }
        finally {
            clearTimeout(timer);
        }
    };
    const run = async (line) => {
        const position = tables.position;
        foldLine(tables, line, position);
        const context = (index) => ({
            channel,
            session,
            position: { line: position, index },
            view: snapshotOf(tables),
            waitUntil: (task) => void background.push(task.catch(() => undefined)),
        });
        if ("progress" in line) {
            await within(events[line.progress.type]?.(line.progress, context(0)), line.progress.type);
            return;
        }
        for (const [index, fact] of line.facts.entries()) {
            await within(events[fact.type]?.(fact, context(index)), fact.type);
        }
        await within(events.committed?.(line, context(line.facts.length)), "committed");
    };
    let offset = input.channel.offset;
    let ended = false;
    let begun = input.begins === undefined;
    for await (const item of items) {
        const { lines, ends } = translate.lines(item);
        for (const line of lines)
            await run(line);
        offset = item.offset + 1;
        begun ||= lines.length > 0;
        ended = ends && lines.some((line) => "facts" in line && line.facts.some((fact) => fact.type === "turn.settled"));
        await checkpoint({ state, tables: ended ? undefined : tables, offset, begun }, item.topic === MODEL_TOPIC);
        if (ends)
            break;
    }
    if (background.length > 0) {
        let timer;
        await Promise.race([
            Promise.all(background),
            new Promise((resolve) => {
                timer = setTimeout(resolve, 30_000);
                timer.unref?.();
            }),
        ]).finally(() => clearTimeout(timer));
    }
    return { state, tables: ended ? undefined : tables, offset };
}
