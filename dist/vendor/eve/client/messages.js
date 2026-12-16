// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/client/messages.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { callRun } from "../protocol/session-projection/selectors.js";
import { callState } from "../protocol/session-projection/ui-selectors.js";
import { callLabel } from "../protocol/session-projection/ui-selectors.js";
import { callOutputSource } from "../protocol/session-projection/ui-selectors.js";
import { callPlace, partPlace, runPlace, turnStepAt, } from "../protocol/session-projection/ui-selectors.js";
import { displayTitle } from "../protocol/session-projection/display-name.js";
export function assistantMessages(sources, turnIds) {
    const { interactions, previews, view } = sources;
    const shows = (turnId) => turnId !== undefined && (turnIds === undefined || turnIds.has(turnId));
    const placed = new Map();
    const results = new Map();
    const place = (turnId, entry) => {
        const entries = placed.get(turnId);
        if (entries === undefined)
            placed.set(turnId, [entry]);
        else
            entries.push(entry);
    };
    const onCall = new Map();
    for (const interaction of Object.values(interactions)) {
        const row = view.interactions[interaction.interactionId];
        const callId = row !== undefined && "callId" in row.subject ? row.subject.callId : undefined;
        const kind = interaction.request.kind;
        if (callId !== undefined &&
            view.calls[callId] !== undefined &&
            (kind === "approval" || kind === "question")) {
            onCall.set(callId, interaction);
        }
        else if (row !== undefined && shows(interaction.turnId)) {
            place(interaction.turnId, {
                at: row.introducedAt,
                part: { ...interaction, type: "interaction" },
                rank: 2,
            });
        }
    }
    const abandonedRun = (runId) => runId !== undefined && view.runs[runId]?.outcome === "abandoned";
    for (const row of Object.values(view.parts)) {
        if (abandonedRun(row.runId))
            continue;
        const at = partPlace(view, row);
        if (!shows(at?.turnId))
            continue;
        if (row.kind === "result")
            results.set(at.turnId, row.value);
        const type = textKind(row.kind);
        if (type === undefined || typeof row.value !== "string")
            continue;
        place(at.turnId, {
            at: row.introducedAt,
            part: { id: row.partId, state: "done", stepIndex: at.stepIndex, text: row.value, type },
            rank: 0,
        });
    }
    for (const row of view.data ?? []) {
        if (!shows(row.turnId))
            continue;
        if (abandonedRun(row.runId))
            continue;
        place(row.turnId, {
            at: row.introducedAt,
            part: {
                ...(row.id !== undefined && { id: row.id }),
                kind: row.kind,
                stepIndex: turnStepAt(view, row.turnId, row.introducedAt),
                type: "data",
                value: row.value,
            },
            rank: 1,
        });
    }
    for (const row of Object.values(view.calls)) {
        if (row.outcome === "abandoned" || abandonedRun(callRun(view, row)))
            continue;
        const at = callPlace(view, row.callId);
        if (!shows(at?.turnId))
            continue;
        const part = toolPart(view, row, previews.calls[row.callId], onCall.get(row.callId), at.stepIndex);
        place(at.turnId, { at: row.introducedAt, part: { ...part, stepIndex: at.stepIndex }, rank: 1 });
    }
    for (const preview of Object.values(previews.parts)) {
        const at = runPlace(view, preview.runId);
        const type = textKind(preview.kind);
        if (!shows(at?.turnId) || type === undefined)
            continue;
        place(at.turnId, {
            at: Infinity,
            part: {
                id: preview.partId,
                state: "streaming",
                stepIndex: at.stepIndex,
                text: preview.text,
                type,
            },
            rank: 0,
        });
    }
    for (const preview of Object.values(previews.calls)) {
        const at = runPlace(view, preview.runId);
        if (!shows(at?.turnId) ||
            preview.kind === undefined ||
            view.calls[preview.callId] !== undefined)
            continue;
        place(at.turnId, {
            at: Infinity,
            part: {
                callId: preview.callId,
                inputText: preview.input,
                kind: preview.kind,
                label: displayTitle(preview.name),
                name: preview.name,
                state: "streaming",
                stepIndex: at.stepIndex,
                type: "tool",
            },
            rank: 1,
        });
    }
    const received = new Map();
    for (const row of Object.values(view.deliveries)) {
        if (!shows(row.turnId) || row.consumedAt === undefined || !sendsMessage(row))
            continue;
        const entry = { at: row.consumedAt, deliveryId: row.deliveryId };
        const entries = received.get(row.turnId);
        if (entries === undefined)
            received.set(row.turnId, [entry]);
        else
            entries.push(entry);
    }
    const messages = new Map();
    for (const turn of Object.values(view.turns)) {
        if (!shows(turn.turnId))
            continue;
        const entries = placed.get(turn.turnId) ?? [];
        if (entries.length === 0 && (turn.runs ?? 0) === 0) {
            messages.set(turn.turnId, []);
            continue;
        }
        entries.sort((a, b) => a.at - b.at || a.rank - b.rank);
        const first = entries[0]?.at ?? Infinity;
        const openers = (received.get(turn.turnId) ?? [])
            .filter((entry) => entry.at > first)
            .sort((a, b) => a.at - b.at);
        const pieces = [[], ...openers.map(() => [])];
        for (const entry of entries) {
            pieces[openers.filter((opener) => opener.at < entry.at).length]?.push(entry);
        }
        const running = turn.status !== "settled";
        const last = running
            ? pieces.length - 1
            : Math.max(0, pieces.findLastIndex((parts) => parts.length > 0));
        const shown = [];
        pieces.forEach((parts, index) => {
            if (parts.length === 0 && !(index === last && (running || last === 0)))
                return;
            const metadata = {
                status: index === last && running ? "streaming" : "complete",
                turnId: turn.turnId,
            };
            if (index === last && results.has(turn.turnId))
                metadata.result = results.get(turn.turnId);
            const opener = index === 0 ? undefined : openers[index - 1]?.deliveryId;
            shown.push({
                at: parts[0]?.at ?? Infinity,
                message: {
                    id: opener === undefined
                        ? `${turn.turnId}:assistant`
                        : `${turn.turnId}:${opener}:assistant`,
                    metadata,
                    parts: parts.map((entry) => entry.part),
                    role: "assistant",
                },
            });
        });
        messages.set(turn.turnId, shown);
    }
    return messages;
}
function textKind(kind) {
    return kind === "text" || kind === "reasoning" ? kind : undefined;
}
function toolPart(view, row, preview, interaction, stepIndex) {
    const { kind, name } = row.capability;
    const running = row.status !== "settled";
    const part = {
        callId: row.callId,
        kind,
        label: callLabel(row, preview),
        name,
        state: callState(view, row.callId),
        stepIndex,
        type: "tool",
    };
    if (row.capability.hidden === true)
        part.hidden = true;
    if ("callId" in row.owner)
        part.parentCallId = row.owner.callId;
    if (row.input !== undefined)
        part.input = row.input;
    const output = running
        ? preview?.output
        : row.outcome === "completed"
            ? callOutputSource(view, row.callId)?.output
            : undefined;
    if (output !== undefined)
        part.output = output;
    const error = row.error ?? row.inputError;
    if (error !== undefined)
        part.error = error;
    if (interaction !== undefined)
        part.interaction = interaction;
    return part;
}
function sendsMessage(row) {
    return row.parts !== undefined && row.parts.length > 0;
}
export function userMessage(row) {
    if (row.turnId === undefined || !sendsMessage(row))
        return undefined;
    return {
        id: `${row.deliveryId}:user`,
        metadata: { status: "complete", turnId: row.turnId },
        parts: receivedParts(row.parts),
        role: "user",
    };
}
export function importedMessages(deliveryId, history) {
    return history.map((message, index) => ({
        id: `${deliveryId}:imported:${String(index)}`,
        metadata: message.id === undefined
            ? { imported: true, status: "complete" }
            : { historyId: message.id, imported: true, status: "complete" },
        parts: importedMessageParts(deliveryId, index, message),
        role: message.role,
    }));
}
function importedMessageParts(deliveryId, messageIndex, message) {
    if (message.parts === undefined) {
        return [{ state: "done", text: message.text, type: "text" }];
    }
    if (message.role === "user") {
        return message.parts.flatMap((part) => {
            if (part.type === "text")
                return [{ state: "done", text: part.text, type: "text" }];
            if (part.type === "file")
                return [toEveFilePart(part)];
            return [];
        });
    }
    let stepIndex = 0;
    let sawToolInStep = false;
    return message.parts.flatMap((part, partIndex) => {
        if (part.type === "text") {
            if (sawToolInStep) {
                stepIndex += 1;
                sawToolInStep = false;
            }
            return [{ state: "done", stepIndex, text: part.text, type: "text" }];
        }
        if (part.type !== "tool")
            return [];
        sawToolInStep = true;
        const base = {
            callId: `${deliveryId}:imported:${String(messageIndex)}:tool:${String(partIndex)}`,
            input: part.input ?? {},
            kind: "tool",
            label: displayTitle(part.name),
            name: part.name,
            stepIndex,
            type: "tool",
        };
        if (part.error === undefined) {
            return [{ ...base, output: part.output, state: "completed" }];
        }
        return [
            { ...base, error: { code: "tool_error", message: part.error }, state: "failed" },
        ];
    });
}
function receivedParts(parts) {
    return parts.map((part) => part.kind === "text" ? { state: "done", text: part.text, type: "text" } : toEveFilePart(part));
}
function toEveFilePart(part) {
    return {
        filename: part.filename,
        mediaType: part.mediaType,
        size: part.size,
        type: "file",
        url: part.url,
    };
}
