import { utf8Length } from "../../shared.js";
import { principalIdentity } from "../../vendor/eve/shared/principal-identity.js";
import { renderTooManyTasksError } from "./render.js";
export const MAX_WORKING_TASKS = 32;
export const MAX_OUTSTANDING_CALLS = 4;
export const MAX_IDLE_TASKS = 10;
const MAX_TERMINAL_TASKS = 100;
export const MAX_TASK_CARRY_BYTES = 128 * 1024;
function taskAttributes(auth) {
    return Object.entries(auth.attributes ?? {}).sort(([a], [b]) => a < b ? -1 : a === b ? 0 : 1);
}
export function sameTaskAuthScope(left, right) {
    return left.authenticator === right.authenticator && (left.issuer ?? "") === (right.issuer ?? "") &&
        JSON.stringify(taskAttributes(left)) === JSON.stringify(taskAttributes(right));
}
export function taskOwner(auth) {
    if (auth === null)
        return "null";
    // Attributes can carry a tenant boundary. Bind to them even if two callers share a principal ID.
    return JSON.stringify([principalIdentity(auth), taskAttributes(auth)]);
}
export function sameChild(a, b) {
    return a.version === b?.version && a.parent.sessionId === b.parent?.sessionId && a.parent.callId === b.parent?.callId &&
        a.parentRunId === b.parentRunId && a.taskId === b.taskId && a.childId === b.childId && a.workflowId === b.workflowId &&
        (a.model === b.model || (typeof a.model === "object" && typeof b.model === "object" &&
            a.model?.key === b.model?.key && a.model?.revision === b.model?.revision));
}
export class TaskTable {
    tasks;
    terminal;
    constructor(from) {
        this.tasks = new Map(from?.idle.map((task) => [task.binding.taskId, task]));
        this.terminal = from?.terminal ?? [];
    }
    get(taskId) {
        return this.tasks.get(taskId);
    }
    owned(taskId, owner, initiator, name) {
        const task = this.get(taskId);
        if (task?.owner === owner && task.initiator === initiator && (name === undefined || task.target.name === name))
            return task;
    }
    working() {
        return [...this.tasks.values()].filter(({ calls }) => calls.length > 0);
    }
    idle() {
        return [...this.tasks.values()].filter(({ calls }) => calls.length === 0).sort((a, b) => b.touched - a.touched);
    }
    admit(task, callId, deadline) {
        const working = this.working();
        if (task.calls.length >= MAX_OUTSTANDING_CALLS) {
            throw new Error(`TOO_MANY_TASKS: ${task.binding.taskId} already has ${MAX_OUTSTANDING_CALLS} calls. Wait for a call to finish.`);
        }
        if (task.calls.length === 0 && working.length >= MAX_WORKING_TASKS) {
            throw new Error(`TOO_MANY_TASKS: ${renderTooManyTasksError(MAX_WORKING_TASKS, working.map(({ binding }) => binding.taskId))}`);
        }
        const call = { callId, sequence: ++task.sequence, deadline };
        task.calls.push(call);
        this.tasks.set(task.binding.taskId, task);
        return call;
    }
    settle(result, now) {
        const task = this.get(result.binding.taskId);
        if (!task || !sameChild(task.binding, result.binding))
            return;
        const index = task.calls.findIndex(({ sequence, callId }) => sequence === result.sequence && callId === result.callId);
        if (index === -1)
            return;
        task.calls.splice(index, 1);
        task.touched = now;
        return task;
    }
    end(task, outcome) {
        if (!this.tasks.delete(task.binding.taskId))
            return [];
        if (!task.oneShot) {
            this.terminal.push({ taskId: task.binding.taskId, outcome });
            if (this.terminal.length > MAX_TERMINAL_TASKS)
                this.terminal.shift();
        }
        return task.calls.splice(0);
    }
    evictionCandidates() {
        return this.idle().slice(MAX_IDLE_TASKS);
    }
    carry(trim = false) {
        const state = { version: 1, idle: this.idle(), terminal: this.terminal };
        if (!trim)
            return state;
        state.terminal = state.terminal.slice();
        while (utf8Length(JSON.stringify(state)) > MAX_TASK_CARRY_BYTES) {
            if (state.terminal.length > 0)
                state.terminal.shift();
            else
                state.idle.pop();
        }
        return state;
    }
    canCarry(trim = false) {
        return this.working().length === 0 && (trim || utf8Length(JSON.stringify(this.carry())) <= MAX_TASK_CARRY_BYTES);
    }
    clearHistory() {
        this.terminal.length = 0;
    }
}
