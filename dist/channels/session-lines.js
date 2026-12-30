import { taskFact } from "./task-facts.js";
import { EVENTS_TOPIC, MODEL_TOPIC, turnIdOf } from "../types.js";
import { emptySessionView, foldLine } from "../vendor/eve/protocol/session-projection/fold.js";
import { translator } from "./deliver.js";
const SOURCE = { channel: "eve" };
export const answerDeliveryId = (callId) => `answer_${callId}`;
export function sessionLineTranslator(sessionId, turns = 0, options) {
    const tables = emptySessionView();
    let number = turns;
    let turn;
    const answeredByMessage = new Set();
    const clearing = new Set();
    let cleared = false;
    const settle = (outcome) => {
        if (turn === undefined)
            return [];
        const { id: turnId } = turn;
        return turn.open.splice(0).map((deliveryId) => ({ type: "delivery.settled", data: { deliveryId, outcome, turnId } }));
    };
    const translate = (item) => {
        if (item.topic === MODEL_TOPIC) {
            if (turn === undefined)
                return undefined;
            const emitted = turn.lines(item).lines;
            const modelFacts = emitted.flatMap((line) => ("facts" in line ? line.facts : []));
            if (modelFacts.length > 0) {
                const at = emitted.find((line) => "facts" in line).at;
                return { at, facts: modelFacts };
            }
            return emitted.find((line) => "progress" in line);
        }
        if (item.topic !== EVENTS_TOPIC)
            return undefined;
        const event = item.data;
        const facts = [];
        if (event.type === "session.ended") {
            facts.push({ type: "session.ended", data: { outcome: event.outcome, cause: { turnId: event.turnId }, error: event.error } });
        }
        else if (event.type === "compact.delivery") {
            const deliveryId = event.id;
            if (event.outcome === undefined) {
                facts.push({ type: "delivery.admitted", data: { deliveryId, source: { control: "compact" } } });
            }
            else {
                facts.push({ type: "delivery.settled", data: {
                        deliveryId, outcome: event.outcome, ...(event.outcome === "failed" && { reason: event.reason ?? "compaction-failed" }),
                    } });
            }
        }
        else if ((event.type === "context.started" || event.type === "context.settled") &&
            event.kind === "compaction" && tables.deliveries[event.changeId] !== undefined) {
            const { changeId, kind } = event;
            if (event.type === "context.started") {
                facts.push({ type: "context.started", data: { changeId, kind, cause: { deliveryId: changeId } } });
            }
            else {
                facts.push({ type: "context.settled", data: { changeId, kind, outcome: event.outcome } });
            }
        }
        else if (event.type === "cancel.ignored") {
            facts.push({ type: "delivery.admitted", data: { deliveryId: event.id, source: SOURCE } }, { type: "delivery.settled", data: { deliveryId: event.id, outcome: "ignored" } });
        }
        else if (event.type === "message.withdrawn") {
            facts.push({ type: "delivery.admitted", data: { deliveryId: event.id, source: SOURCE } }, { type: "delivery.settled", data: { deliveryId: event.id, outcome: "ignored", reason: "withdrawn" } });
        }
        else if (event.type === "message.user" || event.type === "message.reply") {
            const deliveryId = event.id ?? `message_${item.offset}`;
            const reply = event.type === "message.reply";
            if (!reply && event.answers !== undefined)
                answeredByMessage.add(event.answers);
            facts.push({ type: "delivery.admitted", data: { deliveryId, source: SOURCE, ...(reply && { reply: true }) } });
            if (turn === undefined) {
                const turnId = turnIdOf(number);
                const follows = number > 0 && !cleared ? turnIdOf(number - 1) : null;
                cleared = false;
                number += 1;
                turn = {
                    id: turnId,
                    lines: translator({ sessionId, turnId, channel: { name: SOURCE.channel, offset: 0 } }, tables, options?.modelEvents ? { modelEvents: true } : undefined).lines,
                    open: [],
                };
                facts.push({ type: "turn.started", scope: { turnId }, data: { turnId, cause: { deliveryId }, follows } });
            }
            const turnId = turn.id;
            facts.push({ type: "delivery.consumed", scope: { turnId }, data: { deliveryId, turnId, parts: reply ? [] : [{ kind: "text", text: event.text }] } });
            turn.open.push(deliveryId);
        }
        else if (event.type === "data.emitted") {
            facts.push({
                type: "data.emitted",
                ...(event.scope !== undefined && { scope: event.scope }),
                data: {
                    kind: event.kind,
                    ...(event.id !== undefined && { id: event.id }),
                    value: event.value,
                },
            });
        }
        else if ((event.type === "context.started" || event.type === "context.settled") && event.kind === "clear") {
            const { changeId } = event;
            if (event.type === "context.started") {
                if (!clearing.has(changeId))
                    facts.push({ type: "delivery.admitted", data: { deliveryId: changeId, source: SOURCE } });
                clearing.add(changeId);
                facts.push({ type: "context.started", data: { changeId, kind: "clear", cause: { deliveryId: changeId } } });
            }
            else {
                clearing.delete(changeId);
                cleared = true;
                facts.push({ type: "context.settled", data: { changeId, kind: "clear", outcome: "completed", selects: null } }, { type: "delivery.settled", data: { deliveryId: changeId, outcome: "applied" } });
            }
        }
        else if (event.type === "call.progress") {
            return turn?.lines(item).lines[0];
        }
        else if (turn !== undefined) {
            if (event.type === "tool.result" &&
                tables.interactions[event.callId]?.status === "open" &&
                event.output?.status === "answered" &&
                !answeredByMessage.has(event.callId)) {
                const deliveryId = answerDeliveryId(event.callId);
                facts.push({ type: "delivery.admitted", data: { deliveryId, source: SOURCE } });
                turn.open.push(deliveryId);
            }
            if (event.type === "interaction.settled" &&
                tables.interactions[event.interactionId]?.status === "open" &&
                tables.interactions[event.interactionId]?.request.kind === "question" &&
                event.outcome === "accepted" &&
                event.cause === undefined &&
                !answeredByMessage.has(event.interactionId)) {
                const deliveryId = answerDeliveryId(event.interactionId);
                facts.push({ type: "delivery.admitted", data: { deliveryId, source: SOURCE } });
                turn.open.push(deliveryId);
            }
            if (event.type === "response.submitted" && tables.deliveries[event.deliveryId] === undefined) {
                const { deliveryId } = event;
                const turnId = turn.id;
                facts.push({ type: "delivery.admitted", data: { deliveryId, source: SOURCE } }, { type: "delivery.consumed", scope: { turnId }, data: { deliveryId, turnId, parts: [] } });
            }
            const cancel = event.type === "turn.cancelled" ? event.id : undefined;
            if (cancel !== undefined)
                facts.push({ type: "delivery.admitted", data: { deliveryId: cancel, source: SOURCE } });
            facts.push(...turn.lines(item).lines.flatMap((line) => ("facts" in line ? line.facts : [])));
            if (event.type === "response.settled") {
                const deliveryId = tables.responses[event.responseId]?.deliveryId;
                if (deliveryId !== undefined && !Object.values(tables.responses).some((response) => response.deliveryId === deliveryId && response.responseId !== event.responseId && response.status !== "settled")) {
                    facts.push({ type: "delivery.settled", data: { deliveryId, outcome: "applied", turnId: turn.id } });
                }
            }
            if (event.type === "question.asked" || event.type === "turn.paused")
                facts.push(...settle("awaiting-input"));
            if (event.type === "turn.end" || event.type === "turn.error" || event.type === "turn.cancelled") {
                facts.push(...settle(event.type === "turn.error" ? "failed" : "handled"));
                if (cancel !== undefined && event.type === "turn.cancelled" && event.clear)
                    clearing.add(cancel);
                else if (cancel !== undefined) {
                    facts.push({ type: "delivery.settled", data: { deliveryId: cancel, outcome: "applied", turnId: turn.id } });
                }
                turn = undefined;
            }
        }
        else if (event.type === "task.ended") {
            const fact = taskFact(event);
            if (fact !== undefined)
                facts.push(fact);
        }
        // An event from an earlier version of teve has no time, so its line has the time of the read.
        return facts.length > 0 ? { at: new Date(event.at ?? Date.now()).toISOString(), facts } : undefined;
    };
    return (item) => {
        const line = translate(item);
        if (line !== undefined)
            foldLine(tables, line, tables.position);
        return line;
    };
}
