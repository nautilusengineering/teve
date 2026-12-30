import * as wf from "@temporalio/workflow";
import { taskOwner } from "../tasks/table.js";
export class ProgramTasks {
    publish;
    result;
    running = new Map();
    constructor(publish, result) {
        this.publish = publish;
        this.result = result;
    }
    async finish() {
        if (this.running.size > 0)
            await Promise.allSettled([...this.running.values()].map(({ settled }) => settled));
    }
    get size() { return this.running.size; }
    approvalState(id) {
        const task = this.running.get(id);
        if (task === undefined || task.reason !== undefined || task.scope.consideredCancelled)
            return;
        if (task.background)
            return "background";
        if (task.detach !== undefined)
            return "detachable";
    }
    listed(identity) {
        return [...this.running.values()].filter((task) => task.background && (identity === undefined || this.owned(task, identity)))
            .map(({ id, name, label }) => ({ id, tool: name, ...(label !== undefined && { label }) }));
    }
    owned(task, identity) {
        return task.owner === taskOwner(identity.current) && task.initiator === taskOwner(identity.initiator);
    }
    cancel(id, identity) {
        const task = this.running.get(id);
        if (task === undefined || !this.owned(task, identity))
            return false;
        this.stop(task, "cancelled by the parent model");
        return true;
    }
    steer(canBackground) {
        for (const task of this.running.values()) {
            if (task.background || task.reason !== undefined || task.scope.consideredCancelled)
                continue;
            if (canBackground && task.detach !== undefined)
                task.detach();
            else if (task.interruptOnSteer)
                this.stop(task, "interrupted by a steering message");
        }
    }
    stopAll(reason) {
        for (const task of this.running.values())
            this.stop(task, reason);
    }
    stop(task, reason) {
        task.reason ??= reason;
        task.scope.cancel();
    }
    async run(name, callId, identity, options, drive, startTask, project) {
        const background = options.mode === "task";
        const id = background || startTask !== undefined ? wf.uuid4() : callId;
        const task = {
            id, name, label: options.label, owner: taskOwner(identity.current), initiator: taskOwner(identity.initiator),
            background, scope: new wf.CancellationScope(), interruptOnSteer: options.mode === "execute",
        };
        this.running.set(id, task);
        const receipt = `Started task ${id}. Its result will arrive in a <task_result> message.`;
        const start = () => {
            task.background = true;
            this.publish({ type: "task.started", taskId: id, name, kind: "tool", startedBy: { callId } });
            if (startTask === undefined)
                this.publish({ type: "call.started", taskId: id, callId });
            else
                startTask(id);
        };
        if (background)
            start();
        const detached = background || startTask === undefined ? undefined : new Promise((resolve) => {
            task.detach = () => {
                start();
                resolve(receipt);
            };
        });
        const run = task.scope.run(async () => {
            try {
                const output = await drive(wf.uuid4(), (update) => this.publish({
                    type: "call.progress", callId, output: update, ...(task.background && { taskId: id }),
                }), id);
                if (task.background) {
                    const views = project?.(output) ?? { client: output, model: output };
                    this.publish({
                        type: "call.settled", taskId: id, callId, outcome: "completed", output: views.client,
                        ...(views.label !== undefined && { label: views.label }),
                    });
                    this.result(task, "completed", views.model);
                    this.publish({ type: "task.ended", taskId: id, outcome: "completed" });
                }
                return output;
            }
            catch (error) {
                const reason = task.reason ?? (wf.isCancellation(error) ? "parent turn stopped" : undefined);
                if (reason !== undefined) {
                    if (task.background) {
                        this.publish({ type: "call.settled", taskId: id, callId, outcome: "interrupted" });
                        this.result(task, "failed", `The program was cancelled: ${reason}.`, true);
                        this.publish({ type: "task.ended", taskId: id, outcome: "cancelled", reason });
                    }
                    if (!task.background && !wf.isCancellation(error))
                        throw error;
                    if (!task.background)
                        throw new Error(`The program was ${reason}.`);
                }
                else {
                    if (!task.background)
                        throw error;
                    const message = error instanceof Error ? error.message : String(error);
                    this.publish({ type: "call.settled", taskId: id, callId, outcome: "failed", error: message });
                    this.result(task, "failed", message);
                    this.publish({ type: "task.ended", taskId: id, outcome: "failed", error: message });
                }
                return null;
            }
            finally {
                this.running.delete(id);
            }
        });
        task.settled = run;
        if (background)
            return receipt;
        return await (detached === undefined ? run : Promise.race([run, detached]));
    }
}
