import { utf8Length } from "./shared.js";
export const STATE_TOOL_FAILURE = "TeveToolFailureWithState";
export const SESSION_STATE_MAX_SLOTS = 64;
export const SESSION_STATE_MAX_BYTES = 64 * 1024;
export const reservedStatePrefix = (name) => ["teve.", "teve:mount."].find((prefix) => name.startsWith(prefix));
function checkStateBudget(state) {
    if (Object.keys(state).length > SESSION_STATE_MAX_SLOTS ||
        utf8Length(JSON.stringify(state)) > SESSION_STATE_MAX_BYTES) {
        throw new Error("Session state is limited to 64 slots and 64 KiB of JSON.");
    }
}
export class SessionState {
    state;
    constructor(state = {}) {
        this.state = state;
    }
    snapshot() {
        return this.state;
    }
    get(name) {
        return Object.hasOwn(this.state, name) ? JSON.parse(JSON.stringify(this.state[name][1])) : undefined;
    }
    set(name, value) {
        const version = Object.hasOwn(this.state, name) ? this.state[name][0] : 0;
        const copy = JSON.parse(JSON.stringify(value));
        this.commit({ read: { [name]: version }, write: { [name]: copy } });
    }
    commitAuthored(change) {
        if (change !== undefined && Object.keys(change.write).some((name) => reservedStatePrefix(name) !== undefined || !Object.hasOwn(change.read, name))) {
            throw new Error("Invalid authored session state change.");
        }
        this.commit(change);
    }
    commit(change) {
        if (change === undefined)
            return;
        const writes = Object.entries(change.write);
        if (writes.length === 0)
            return;
        for (const [name, version] of Object.entries(change.read)) {
            const current = Object.hasOwn(this.state, name) ? this.state[name][0] : 0;
            if (current !== version) {
                throw new Error("Session state conflict: another operation changed a slot this operation read. The operation may already have performed external work.");
            }
        }
        const next = Object.fromEntries([
            ...Object.entries(this.state),
            ...writes.map(([name, value]) => [name, [(change.read[name] ?? 0) + 1, value]]),
        ]);
        checkStateBudget(next);
        this.state = next;
    }
}
