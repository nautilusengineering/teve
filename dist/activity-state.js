import { plainJson } from "./dynamic-step.js";
import { contextScopeValue, withContextScopeValue } from "./sandbox/shims/context.js";
import { SessionState } from "./session-state.js";
const ACTIVITY_STATE = Symbol.for("teve.activity-state");
const WORKFLOW_STEP = Symbol.for("teve.workflow-tool-step");
export class ActivityState {
    base;
    values = new Map();
    constructor(base, prior) {
        this.base = base;
        if (prior === undefined)
            return;
        for (const name of Object.keys(prior.read)) {
            const value = Object.hasOwn(prior.write, name) ? prior.write[name] : base[name]?.[1];
            this.values.set(name, structuredClone(value));
        }
    }
    run(fn) {
        return withContextScopeValue(ACTIVITY_STATE, this, fn);
    }
    get(name, initial) {
        if (!this.values.has(name)) {
            const value = Object.hasOwn(this.base, name) ? structuredClone(this.base[name][1]) : initial();
            this.values.set(name, value);
        }
        return this.values.get(name);
    }
    set(name, value) {
        this.values.set(name, value);
    }
    change() {
        const read = [];
        const write = [];
        for (const [name, value] of this.values) {
            const base = Object.hasOwn(this.base, name) ? this.base[name] : undefined;
            const json = plainJson(value, `State "${name}"`);
            read.push([name, base?.[0] ?? 0]);
            if (base === undefined || JSON.stringify(json) !== JSON.stringify(base[1]))
                write.push([name, json]);
        }
        if (write.length === 0)
            return undefined;
        const change = { read: Object.fromEntries(read), write: Object.fromEntries(write) };
        new SessionState(this.base).commitAuthored(change);
        return change;
    }
}
export class WorkflowStepStateError extends Error {
    fatal = true;
    constructor() {
        super('defineState() get() and update() are unavailable inside a ctx.step() function. Return the value from the workflow tool and update state in a "call.settled" hook.');
    }
}
export function activeActivityState() {
    if (contextScopeValue(WORKFLOW_STEP) === true)
        throw new WorkflowStepStateError();
    const state = contextScopeValue(ACTIVITY_STATE);
    if (state === undefined)
        throw new Error("No active teve context. Use defineState() from a session tool, hook, channel handler, or dynamic callback.");
    return state;
}
export function withoutWorkflowStepState(fn) {
    return withContextScopeValue(WORKFLOW_STEP, true, fn);
}
export async function withActivityState(snapshot, fn, prior) {
    if (snapshot === undefined)
        return await fn(() => undefined);
    const state = new ActivityState(snapshot, prior);
    return await state.run(async () => {
        const result = await fn(() => state.change());
        const stateChange = state.change();
        return { ...result, ...(stateChange !== undefined && { stateChange }) };
    });
}
