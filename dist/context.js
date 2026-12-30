import { activeActivityState } from "./activity-state.js";
import { reservedStatePrefix } from "./session-state.js";
export function defineState(name, initial) {
    const reserved = reservedStatePrefix(name);
    if (reserved !== undefined) {
        throw new Error(`defineState() name "${name}" uses the reserved "${reserved}" prefix. Use an application-owned namespace instead.`);
    }
    return {
        get: () => activeActivityState().get(name, initial),
        update(fn) {
            const state = activeActivityState();
            state.set(name, fn(state.get(name, initial)));
        },
    };
}
