import { ApplicationFailure, Context } from "@temporalio/activity";
import { plainJson } from "./dynamic-step.js";
import { contextScopeValue, withContextScopeValue } from "./sandbox/shims/context.js";
import { SESSION_STATE_MAX_BYTES, SESSION_STATE_MAX_SLOTS, STATE_COMMIT_UPDATE, STATE_MAX_REBASES, } from "./session-state.js";
import { utf8Length } from "./shared.js";
const ACTIVITY_STATE = Symbol.for("teve.activity-state");
const WORKFLOW_STEP = Symbol.for("teve.workflow-tool-step");
const STREAMING_COMMIT_INTERVAL_MS = 5_000;
function same(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
}
function replayUpdaters(updates, current) {
    try {
        return updates.reduce((value, fn) => fn(value), structuredClone(current));
    }
    catch (error) {
        throw ApplicationFailure.nonRetryable(error instanceof Error ? error.message : String(error));
    }
}
export class ActivityState {
    base;
    slots = new Map();
    committedAt = 0;
    through;
    constructor(base, prior) {
        this.base = base;
        for (const [name, value] of Object.entries(prior?.write ?? {})) {
            this.ensure(name, () => structuredClone(value));
        }
    }
    run(fn) {
        return withContextScopeValue(ACTIVITY_STATE, this, fn);
    }
    ensure(name, initial) {
        const existing = this.slots.get(name);
        if (existing !== undefined)
            return existing;
        const base = Object.hasOwn(this.base, name) ? this.base[name] : undefined;
        const value = base === undefined ? initial() : structuredClone(base[1]);
        const expected = plainJson(value, `State "${name}"`);
        const slot = { updates: [], version: base?.[0] ?? 0, value, expected, editedDirectly: false };
        this.slots.set(name, slot);
        return slot;
    }
    get(name, initial) {
        return this.ensure(name, initial).value;
    }
    update(name, initial, fn) {
        const slot = this.ensure(name, initial);
        const before = plainJson(slot.value, `State "${name}"`);
        const next = fn(structuredClone(slot.value));
        const expected = plainJson(next, `State "${name}"`);
        slot.editedDirectly ||= !same(slot.expected, before);
        slot.updates.push(fn);
        slot.value = next;
        slot.expected = expected;
    }
    change(kind) {
        const read = [];
        const write = [];
        for (const [name, slot] of this.slots) {
            const base = Object.hasOwn(this.base, name) ? this.base[name] : undefined;
            const value = plainJson(slot.value, `State "${name}"`);
            slot.editedDirectly ||= !same(slot.expected, value);
            const mutated = slot.updates.length > 0 || slot.editedDirectly;
            if ((kind === "initial" && (base !== undefined || mutated)) ||
                (kind === "mutation" && !mutated) ||
                (base !== undefined && !mutated))
                continue;
            read.push([name, slot.version]);
            write.push([name, value]);
        }
        if (write.length === 0)
            return undefined;
        const change = { read: Object.fromEntries(read), write: Object.fromEntries(write) };
        if (write.length > SESSION_STATE_MAX_SLOTS || utf8Length(JSON.stringify(change.write)) > SESSION_STATE_MAX_BYTES) {
            throw ApplicationFailure.nonRetryable("Session state is limited to 64 slots and 64 KiB of JSON.");
        }
        return change;
    }
    async checkpoint(operation, part, streaming) {
        const resuming = this.through === undefined && Context.current().info.attempt > 1;
        if (!streaming || resuming || part <= (this.through ?? -1) ||
            Date.now() - this.committedAt >= STREAMING_COMMIT_INTERVAL_MS) {
            this.committedAt = Date.now();
            await this.finish(operation, part);
        }
        if (this.change("mutation") !== undefined)
            return undefined;
        return { stateSnapshot: this.base, stateChange: this.initializations() };
    }
    initializations() {
        const change = this.change("initial");
        return change === undefined ? undefined : { ...change, initialize: true };
    }
    async finish(operation, part = 0, safeOutput = () => true) {
        const result = operation === undefined ? this.change("all") : this.initializations();
        let change = operation === undefined ? result : this.change("mutation");
        if (!safeOutput(result) || !safeOutput(change)) {
            throw ApplicationFailure.nonRetryable("The tool put a credential in session state. Store data fetched with the credential instead.");
        }
        if (operation === undefined || change === undefined)
            return result;
        if (part <= (this.through ?? -1)) {
            for (const name of Object.keys(change.write))
                this.slots.delete(name);
            return result;
        }
        const context = Context.current();
        const execution = context.info.workflowExecution;
        if (execution === undefined || context.info.isLocal) {
            throw ApplicationFailure.nonRetryable("Session state writes require a remote session activity.");
        }
        const handle = context.client.workflow.getHandle(execution.workflowId, execution.runId);
        const sent = Object.entries(change.write).map(([name, value]) => {
            const slot = this.slots.get(name);
            return { name, value, count: slot.updates.length, editedDirectly: slot.editedDirectly };
        });
        for (let retry = 0; retry <= STATE_MAX_REBASES; retry++) {
            context.cancellationSignal.throwIfAborted();
            const reply = await handle.executeUpdate(STATE_COMMIT_UPDATE, {
                args: [{ operation, part, change }],
                updateId: `teve.state:${operation}:${part}:${context.info.attempt}:${retry}`,
            });
            if (reply.status === "closed")
                throw ApplicationFailure.nonRetryable("The session stopped accepting state for this activity.");
            if (reply.status === "rejected")
                throw ApplicationFailure.nonRetryable(reply.message);
            if (reply.status === "committed") {
                this.through = reply.through ?? part;
                this.base = part > 0 && part < Number.MAX_SAFE_INTEGER ? reply.slots : { ...this.base, ...reply.slots };
                for (const { name, value, count } of sent) {
                    const slot = this.slots.get(name);
                    const local = plainJson(slot.value, `State "${name}"`);
                    if (slot.updates.length === count && same(local, value)) {
                        this.slots.delete(name);
                        continue;
                    }
                    const [version, committed] = reply.slots[name];
                    slot.updates.splice(0, count);
                    const editedDirectly = !same(slot.expected, local);
                    if (editedDirectly && !same(committed, value)) {
                        throw ApplicationFailure.nonRetryable("Concurrent state edits must use defineState().update(fn).");
                    }
                    const next = editedDirectly ? slot.value : this.run(() => replayUpdaters(slot.updates, committed));
                    slot.version = version;
                    slot.expected = editedDirectly ? committed : plainJson(next, `State "${name}"`);
                    slot.value = next;
                    slot.editedDirectly = editedDirectly;
                }
                return result;
            }
            if (retry === STATE_MAX_REBASES)
                break;
            const read = { ...change.read };
            const write = { ...change.write };
            for (const { name, count, editedDirectly } of sent) {
                if (!Object.hasOwn(reply.slots, name))
                    continue;
                if (editedDirectly) {
                    throw ApplicationFailure.nonRetryable("Concurrent state edits must use defineState().update(fn).");
                }
                const [version, current] = reply.slots[name];
                const updates = this.slots.get(name).updates.slice(0, count);
                const value = this.run(() => replayUpdaters(updates, current));
                read[name] = version;
                write[name] = plainJson(value, `State "${name}"`);
            }
            change = { read, write };
            if (utf8Length(JSON.stringify(write)) > SESSION_STATE_MAX_BYTES) {
                throw ApplicationFailure.nonRetryable("Session state is limited to 64 slots and 64 KiB of JSON.");
            }
            if (!safeOutput(change)) {
                throw ApplicationFailure.nonRetryable("The tool put a credential in session state. Store data fetched with the credential instead.");
            }
        }
        throw ApplicationFailure.nonRetryable("Session state is busy. The activity reached its state rebase limit.");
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
export async function withActivityState(snapshot, operation, fn, prior) {
    if (snapshot === undefined)
        return await fn();
    const state = new ActivityState(snapshot, prior);
    return await state.run(async () => {
        const result = await fn(state);
        const stateChange = await state.finish(operation, Number.MAX_SAFE_INTEGER);
        return { ...result, ...(stateChange !== undefined && { stateChange }) };
    });
}
