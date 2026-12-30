import * as wf from "@temporalio/workflow";
import type { JSONValue } from "ai";
import type { TurnIdentity } from "../../types.js";
import type { ListedTask } from "../tasks/render.js";
import { taskOwner } from "../tasks/table.js";
import type { TaskEvent } from "../tasks/types.js";
import type { ProgramOptions } from "../code-mode/tool.js";

interface ProgramTask {
  id: string;
  name: string;
  label?: string;
  owner: string;
  initiator: string;
  background: boolean;
  scope: wf.CancellationScope;
  reason?: string;
  settled?: Promise<JSONValue>;
}

export class ProgramTasks {
  private readonly running = new Map<string, ProgramTask>();

  constructor(
    private readonly publish: (event: TaskEvent) => void,
    private readonly result: (task: ProgramTask, status: "completed" | "failed", output: unknown, cancelled?: true) => void,
  ) {}

  async finish(): Promise<void> {
    if (this.running.size > 0) await Promise.allSettled([...this.running.values()].map(({ settled }) => settled));
  }

  get size() { return this.running.size; }

  listed(identity?: TurnIdentity): ListedTask[] {
    return [...this.running.values()].filter((task) => task.background && (identity === undefined || this.owned(task, identity)))
      .map(({ id, name, label }) => ({ id, tool: name, ...(label !== undefined && { label }) }));
  }

  private owned(task: ProgramTask, identity: TurnIdentity): boolean {
    return task.owner === taskOwner(identity.current) && task.initiator === taskOwner(identity.initiator);
  }

  cancel(id: string, identity: TurnIdentity): boolean {
    const task = this.running.get(id);
    if (task === undefined || !this.owned(task, identity)) return false;
    this.stop(task, "cancelled by the parent model");
    return true;
  }

  stopForeground(): void {
    for (const task of this.running.values()) {
      if (!task.background) this.stop(task, "interrupted by a steering message");
    }
  }

  stopAll(reason: string): void {
    for (const task of this.running.values()) this.stop(task, reason);
  }

  private stop(task: ProgramTask, reason: string): void {
    task.reason ??= reason;
    task.scope.cancel();
  }

  async run(
    name: string, callId: string, identity: TurnIdentity, options: ProgramOptions & { label?: string },
    drive: (programId: string, progress: (update: JSONValue) => void) => Promise<JSONValue>,
    startTask?: (taskId: string) => void,
  ): Promise<JSONValue> {
    const background = options.mode === "task";
    const id = background ? wf.uuid4() : callId;
    const task: ProgramTask = {
      id, name, label: options.label, owner: taskOwner(identity.current), initiator: taskOwner(identity.initiator),
      background, scope: new wf.CancellationScope(),
    };
    this.running.set(id, task);
    if (background) {
      this.publish({ type: "task.started", taskId: id, name, kind: "tool", startedBy: { callId } });
      if (startTask === undefined) this.publish({ type: "call.started", taskId: id, callId });
      else startTask(id);
    }
    const run = task.scope.run(async () => {
      try {
        const output = await drive(wf.uuid4(), (update) => this.publish({
          type: "call.progress", callId, output: update, ...(background && { taskId: id }),
        }));
        if (background) {
          this.publish({ type: "call.settled", taskId: id, callId, outcome: "completed", output });
          this.result(task, "completed", output);
          this.publish({ type: "task.ended", taskId: id, outcome: "completed" });
        }
        return output;
      } catch (error) {
        const reason = task.reason ?? (wf.isCancellation(error) ? "parent turn stopped" : undefined);
        if (reason !== undefined) {
          if (background) {
            this.publish({ type: "call.settled", taskId: id, callId, outcome: "interrupted" });
            this.result(task, "failed", `The program was cancelled: ${reason}.`, true);
            this.publish({ type: "task.ended", taskId: id, outcome: "cancelled", reason });
          }
          if (!background && !wf.isCancellation(error)) throw error;
          if (!background) throw new Error(`The program was ${reason}.`);
        } else {
          if (!background) throw error;
          const message = error instanceof Error ? error.message : String(error);
          this.publish({ type: "call.settled", taskId: id, callId, outcome: "failed", error: message });
          this.result(task, "failed", message);
          this.publish({ type: "task.ended", taskId: id, outcome: "failed", error: message });
        }
        return null;
      } finally {
        this.running.delete(id);
      }
    });
    task.settled = run;
    if (!background) return await run;
    return `Started task ${id}. Its result will arrive in a <task_result> message.`;
  }
}
