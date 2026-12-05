import { emptyPreviews } from "./fold.js";
const KEY = Symbol.for("eve.session-view-registry.v1");
const snapshots = (globalThis[KEY] ??= new WeakMap());
const immutableRows = new WeakMap();
function immutable(value) {
    if (value === null || typeof value !== "object")
        return value;
    const existing = immutableRows.get(value);
    if (existing !== undefined)
        return existing;
    const copy = structuredClone(value);
    const pending = [copy];
    const seen = new Set();
    while (pending.length > 0) {
        const next = pending.pop();
        if (seen.has(next))
            continue;
        seen.add(next);
        for (const child of Object.values(next)) {
            if (child !== null && typeof child === "object")
                pending.push(child);
        }
        Object.freeze(next);
    }
    immutableRows.set(value, copy);
    immutableRows.set(copy, copy);
    return copy;
}
function table(rows) {
    return Object.freeze(Object.fromEntries(Object.entries(rows).map(([id, row]) => [id, immutable(row)])));
}
export function snapshotOf(view, previews = emptyPreviews(), pending = []) {
    const snapshot = Object.freeze({});
    snapshots.set(snapshot, {
        tables: Object.freeze({
            position: view.position,
            session: immutable(view.session),
            calls: table(view.calls),
            changes: table(view.changes),
            children: table(view.children),
            deliveries: table(view.deliveries),
            interactions: table(view.interactions),
            parts: table(view.parts),
            responses: table(view.responses),
            runs: table(view.runs),
            tasks: table(view.tasks),
            turns: table(view.turns),
            usage: immutable(view.usage),
            selection: immutable(view.selection),
        }),
        previews: Object.freeze({ calls: table(previews.calls), parts: table(previews.parts) }),
        pending: immutable(pending),
    });
    return snapshot;
}
export function snapshotState(view) {
    const state = snapshots.get(view);
    if (state === undefined)
        throw new TypeError("Invalid SessionView. Use emptySessionView() or a snapshot supplied by eve.");
    return state;
}
export function sessionTables(view) {
    return snapshotState(view).tables;
}
