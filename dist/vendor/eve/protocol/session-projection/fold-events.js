// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/protocol/session-projection/fold-events.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { isProgressType } from "../session-events/catalog.js";
import { emptyPreviews, emptySessionView, foldLine, foldReceivedEvent, } from "./fold.js";
export function foldEvents(view, events, options = {}) {
    let start = 0;
    while (start < events.length) {
        const line = events[start].meta.position.line;
        let end = start + 1;
        while (end < events.length && events[end].meta.position.line === line)
            end += 1;
        const group = events.slice(start, end);
        const last = group.at(-1);
        if (last.meta.endOfLine === false)
            return events.slice(start);
        const trailing = (event) => isProgressType(event.type) && event.meta.position.index > 0;
        const committed = group.filter((event) => !trailing(event));
        const first = committed[0];
        if (first !== undefined) {
            const stored = committed.length === 1 && isProgressType(first.type)
                ? { progress: first }
                : { at: first.meta.at, facts: committed };
            foldLine(view, stored, line, options);
        }
        for (const event of group.filter(trailing))
            foldReceivedEvent(view, event, options.previews);
        start = end;
    }
    return [];
}
export function viewOfEvents(events) {
    const view = emptySessionView();
    const previews = emptyPreviews();
    foldEvents(view, events, { previews });
    return { previews, view };
}
