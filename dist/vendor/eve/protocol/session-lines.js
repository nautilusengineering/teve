// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/protocol/session-lines.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { isFactType, isProgressType } from "./session-events/catalog.js";
import { isLiveProgress, } from "./session-events/envelope.js";
export function isKnownRecordType(type) {
    return isFactType(type) || isProgressType(type);
}
export function linesOf(events, at) {
    const lines = [];
    let facts = [];
    const flush = () => {
        if (facts.length === 0)
            return;
        lines.push({ at, facts });
        facts = [];
    };
    for (const event of events) {
        if (isProgressType(event.type)) {
            flush();
            lines.push({ progress: event });
        }
        else {
            facts.push(event);
        }
    }
    flush();
    return lines;
}
export function eventsOfLine(line, position, progressAt) {
    const records = "facts" in line ? line.facts : [line.progress];
    const at = "facts" in line ? line.at : progressAt;
    const events = [];
    records.forEach((raw, index) => {
        if (raw === null || typeof raw !== "object")
            return;
        const record = raw;
        if (!isKnownRecordType(record.type))
            return;
        events.push({
            ...record,
            meta: { at, endOfLine: false, position: { index, line: position } },
        });
    });
    const last = events.at(-1);
    if (last !== undefined) {
        events[events.length - 1] = { ...last, meta: { ...last.meta, endOfLine: true } };
    }
    return events;
}
export function createEventReader(progressAt = new Date(0).toISOString()) {
    let lastAt = progressAt;
    let progressIndex = 1;
    return {
        read(line, position) {
            if ("facts" in line)
                lastAt = line.at;
            const events = eventsOfLine(line, position, lastAt);
            if (isLiveProgress(line)) {
                const event = events[0];
                if (position < 0 || event === undefined || !isProgressType(event.type))
                    return [];
                return [
                    {
                        ...event,
                        meta: { ...event.meta, position: { index: progressIndex++, line: position } },
                    },
                ];
            }
            progressIndex = "facts" in line ? line.facts.length : 1;
            return events;
        },
    };
}
