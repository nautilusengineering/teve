import * as wf from "@temporalio/workflow";
import { MODEL_REASONING_LEVELS, type ModelReasoning } from "../../define.js";
import type { JSONValue, ModelMessage } from "ai";
import type { SessionAuthContext } from "../../channels/shims/channel.js";
import type { RunToolInput, TeveActivities } from "../../activities.js";
import { PROGRAM_LIMITS } from "../code-mode/limits.js";
import type { ProgramHostAction } from "../code-mode/types.js";
import { ProgramTasks } from "../dynamic-workflow/program-tasks.js";
import { rootMessage, utf8Length } from "../../shared.js";
import { sessionNameOfWorkflowId, taskWorkflowId } from "../../types.js";
import type { FileRef, SessionSchedule, TurnIdentity } from "../../types.js";
import { childStreamPath } from "./path.js";
import {
  TASK_RESULTS_MAX_BYTES, TASK_RESULTS_MAX_LINES, type ListedTask, type TaskWaitResult,
  renderStoppedTask, renderTaskResult, renderTasksNote, renderTooManyTasksError, renderUnknownCancelTaskError,
  taskReceipt, truncateTaskResult,
} from "./render.js";
import { type AgentTask, type TaskCarry, MAX_WORKING_TASKS, sameChild, TaskTable, taskOwner } from "./table.js";
import {
  type ChildAdmission, type ChildBinding, type ChildCall, type ChildSettlement, type ChildTurnAuth, type RemoteDelivery, type TaskEvent, type TaskOutcome, type TaskTarget,
  CHILD_SETTLE, TASK_CALL_MS, TASK_IDLE_MS,
} from "./types.js";

const { admitChild, closeChild, resolveChildModel } = wf.proxyActivities<TeveActivities>({
  startToCloseTimeout: "5 seconds",
  scheduleToCloseTimeout: "20 seconds",
  retry: { maximumAttempts: 3 },
});

const { admitRemoteChild, probeRemoteCreate } = wf.proxyActivities<TeveActivities>({
  startToCloseTimeout: "15 seconds",
  scheduleToCloseTimeout: "25 seconds",
  retry: { maximumAttempts: 1 },
});

const retryRemoteCreate = wf.proxyActivities<Pick<TeveActivities, "admitRemoteChild">>({
  startToCloseTimeout: "10 seconds",
  scheduleToCloseTimeout: "35 seconds",
  retry: { initialInterval: "1 second", maximumAttempts: 3 },
}).admitRemoteChild;

const { waitRemoteChild } = wf.proxyActivities<TeveActivities>({
  startToCloseTimeout: "16 minutes",
  scheduleToCloseTimeout: "16 minutes",
  heartbeatTimeout: "8 seconds",
  retry: { initialInterval: "1 second", maximumInterval: "10 seconds" },
});

const { closeRemoteChild } = wf.proxyActivities<TeveActivities>({
  startToCloseTimeout: "12 seconds",
  scheduleToCloseTimeout: "25 seconds",
  retry: { maximumAttempts: 2 },
});

const remoteFailure = (error: unknown) => {
  const cause = error instanceof wf.ActivityFailure ? error.cause : error;
  return cause instanceof wf.ApplicationFailure ? cause.message : "The remote agent request could not be confirmed. The outcome is unknown.";
};

const MAX_CALLS_PER_TURN = 48;
const MAX_MANAGED_HISTORY_BYTES = 32 * 1024 * 1024;

function childAuth(auth: SessionAuthContext | null): SessionAuthContext | null {
  if (auth === null) return null;
  const { authenticator, principalId, principalType, issuer, subject, attributes } = auth;
  return { authenticator, principalId, principalType, issuer, subject, attributes };
}

export function boundedOutcome(outcome: TaskOutcome, oneShot?: true): TaskOutcome {
  if (outcome.type === "reply" && oneShot) {
    const value = outcome.data === undefined ? outcome.text : outcome.data;
    if (utf8Length(JSON.stringify(value)) > PROGRAM_LIMITS.hostValue) {
      return { type: "error", message: "Host output exceeds 16 KiB." };
    }
    return outcome.data === undefined ? outcome : { type: "reply", text: "", data: outcome.data };
  }
  if (outcome.type === "reply" && outcome.data === undefined) {
    return { type: "reply", text: truncateTaskResult(outcome.text) };
  }
  if (outcome.type === "error") return { type: "error", message: truncateTaskResult(outcome.message) };
  if (utf8Length(JSON.stringify(outcome)) <= TASK_RESULTS_MAX_BYTES) return outcome;
  return { type: "error", message: "The delegated turn exceeded the 50 KiB structured result limit." };
}

export async function reportChildOutcome(
  admitted: ChildAdmission, outcome: TaskOutcome, outputOf?: { callId: string }, usage?: ChildSettlement["usage"],
): Promise<void> {
  const { binding, callId, sequence } = admitted;
  const result: ChildSettlement = { binding, callId, sequence, outcome: boundedOutcome(outcome, admitted.oneShot), ...(outputOf && { outputOf }), ...(usage && { usage }) };
  try {
    await wf.getExternalWorkflowHandle(binding.parent.sessionId).signal(CHILD_SETTLE, result);
  } catch (error) {
    if (wf.isCancellation(error)) throw error;
    wf.log.warn("teve could not report a delegated turn", { taskId: binding.taskId });
  }
}

type QueuedResult = {
  id: string; owner: string; initiator: string; status: "completed" | "failed";
  message: ModelMessage; bytes: number; lines: number;
};

export class TaskRuntime {
  private readonly table: TaskTable;
  private readonly results: QueuedResult[] = [];
  private readonly offeredResults: QueuedResult[] = [];
  private retainUnread = false;
  private readonly publish: (event: TaskEvent) => void;
  hasStarted: boolean;
  private readonly pending = new Map<string, Promise<void>>();
  private readonly cleanup = new Set<Promise<void>>();
  private readonly remoteWaits = new Map<string, wf.CancellationScope>();
  private readonly timers = new Map<string, wf.CancellationScope>();
  private readonly pauses = new Map<string, { requests: Set<string>; remaining: Map<number, number> }>();
  private readonly oneShot = new Map<string, { outcome?: TaskOutcome }>();
  readonly programs: ProgramTasks;
  private programHistory = 0;
  private callsThisTurn = 0;
  private historyAtTurnStart = 0;

  constructor(
    carried: TaskCarry | undefined,
    private readonly info: wf.WorkflowInfo,
    publish: (event: TaskEvent) => void,
    private readonly recordRemoteUsage?: (usage: ChildSettlement["usage"]) => void,
  ) {
    this.table = new TaskTable(carried);
    this.hasStarted = carried?.started === true || (carried !== undefined && carried.idle.length + carried.terminal.length > 0);
    this.publish = (event) => {
      if (event.type === "task.started") this.hasStarted = true;
      publish(event);
    };
    this.programs = new ProgramTasks(this.publish, (task, status, output, cancelled) => {
      if (!cancelled || this.retainUnread) this.recordResult(task.id, task.name, task, status, output);
    });
  }

  beginTurn(recordedHistoryBytes = 0, retainUnread = false) {
    this.retainUnread = retainUnread;
    this.callsThisTurn = 0;
    this.programHistory = 0;
    this.historyAtTurnStart = recordedHistoryBytes;
    for (const task of this.table.idle()) {
      if (this.idleExpired(task)) this.end(task, "cancelled", "idle expiry");
    }
  }

  reserveProgramHistory(bytes: number): void {
    if (this.historyAtTurnStart + this.programHistory + bytes + this.callsThisTurn * 128 * 1024 >= MAX_MANAGED_HISTORY_BYTES) {
      throw new Error("This turn has insufficient history space for the program.");
    }
    this.programHistory += bytes;
  }

  checkProgramCapacity(): void {
    if (this.programs.size + this.table.working().length >= MAX_WORKING_TASKS) {
      throw new Error(`TOO_MANY_TASKS: ${renderTooManyTasksError(MAX_WORKING_TASKS, this.listedWorking().map(({ id }) => id))}`);
    }
  }

  working = () => this.table.working().length > 0 || this.programs.size > 0;
  ready = (identity?: TurnIdentity) => this.results.some((result) => this.visible(result, identity));

  private visible(result: QueuedResult, identity?: TurnIdentity): boolean {
    return !this.retainUnread || identity === undefined ||
      (result.owner === taskOwner(identity.current) && result.initiator === taskOwner(identity.initiator));
  }

  takeResults(identity?: TurnIdentity): ModelMessage[] {
    let remainingBytes = TASK_RESULTS_MAX_BYTES;
    let remainingLines = TASK_RESULTS_MAX_LINES;
    const taken: QueuedResult[] = [];
    for (let i = 0; i < this.results.length;) {
      const result = this.results[i]!;
      if (!this.visible(result, identity)) {
        i++;
        continue;
      }
      if (result.bytes > remainingBytes || result.lines > remainingLines) break;
      remainingBytes -= result.bytes;
      remainingLines -= result.lines;
      taken.push(result);
      this.results.splice(i, 1);
    }
    if (this.retainUnread) this.offeredResults.push(...taken);
    return taken.map(({ message }) => message);
  }

  commitResults(messages: Iterable<ModelMessage>): void {
    if (this.offeredResults.length === 0) return;
    const delivered = new Set(messages);
    for (let i = this.offeredResults.length - 1; i >= 0; i--) {
      if (delivered.has(this.offeredResults[i]!.message)) this.offeredResults.splice(i, 1);
    }
  }

  restoreUnreadResults(): void {
    this.results.unshift(...this.offeredResults.splice(0));
  }

  private hasQueuedResult(taskId: string): boolean {
    return this.retainUnread && this.results.some(({ id }) => id === taskId);
  }

  private idleExpired(task: AgentTask): boolean {
    return task.calls.length === 0 && Date.now() - task.touched >= TASK_IDLE_MS;
  }

  expired(binding: ChildBinding): void {
    const task = this.table.get(binding?.taskId);
    if (task !== undefined && sameChild(task.binding, binding)) {
      this.end(task, task.calls.length === 0 ? "cancelled" : "failed", "The delegated session expired.", false);
    }
  }

  private list(tasks: AgentTask[], identity?: TurnIdentity): ListedTask[] {
    return tasks.filter((task) => !task.oneShot && !this.idleExpired(task) &&
        (identity === undefined || this.owned(task.binding.taskId, identity) !== undefined))
      .map(({ binding, target, label }) => ({ id: binding.taskId, tool: target.name, ...(label !== undefined && { label }) }));
  }

  listedWorking(identity?: TurnIdentity): ListedTask[] {
    return [...this.list(this.table.working(), identity), ...this.programs.listed(identity)];
  }

  note(identity: TurnIdentity, awaitingApproval?: ReadonlySet<string>): { role: "user"; content: string } | undefined {
    const working = this.listedWorking(identity);
    const idle = this.list(this.table.idle().filter(({ binding }) => !this.hasQueuedResult(binding.taskId)), identity);
    if (working.length + idle.length > 0) return { role: "user", content: renderTasksNote({ idle, working, awaitingApproval }) };
  }

  waitResult(identity: TurnIdentity, status: TaskWaitResult["status"]): TaskWaitResult {
    const working = this.listedWorking(identity).map(({ id }) => id);
    return status === "settled"
      ? { status, working, settled: this.results.filter((result) => this.visible(result, identity)).map(({ id, status }) => ({ id, status })) }
      : { status, working };
  }

  private owned(id: string, identity: TurnIdentity, target?: string) {
    return this.table.owned(id, taskOwner(identity.current), taskOwner(identity.initiator), target);
  }

  binding(input: { taskId?: string; callId?: string; childId?: string; owner: string; initiator?: string }): { binding: ChildBinding; status: "working" | "idle" } | undefined {
    const task = input.taskId === undefined
      ? [...this.table.working(), ...this.table.idle()].find(({ binding }) =>
        binding.childId === input.childId && binding.parent.callId === input.callId)
      : this.table.get(input.taskId);
    if (task?.opened && !task.remoteHttp && !this.idleExpired(task) && task.owner === input.owner &&
        (input.initiator === undefined || task.initiator === input.initiator)) {
      return { binding: task.binding, status: task.calls.length > 0 ? "working" : "idle" };
    }
  }

  async callProgramChild(
    target: TaskTarget, callId: string, input: Extract<ProgramHostAction, { kind: "agent" }>["input"],
    identity: TurnIdentity, request: RunToolInput, schedule?: SessionSchedule,
    startTask?: (taskId: string) => void,
    live?: ChildAdmission["live"],
    turnAuth?: () => ChildTurnAuth | undefined,
  ): Promise<JSONValue> {
    const task = this.create(target, callId, taskOwner(identity.current), taskOwner(identity.initiator), request.agent);
    task.oneShot = true;
    const state: { outcome?: TaskOutcome } = {};
    this.oneShot.set(task.binding.taskId, state);
    try {
      await this.admit(target, callId, input, identity, request, schedule, task, startTask, live, turnAuth);
      await wf.condition(() => state.outcome !== undefined);
      const outcome = state.outcome!;
      if (outcome.type !== "reply") {
        throw new Error(outcome.type === "error" ? outcome.message : "The delegated turn was cancelled.");
      }
      if (input.outputSchema !== undefined && outcome.data === undefined) {
        throw new Error("The delegated turn returned no structured result.");
      }
      return (outcome.data === undefined ? outcome.text : outcome.data) as JSONValue;
    } finally {
      this.oneShot.delete(task.binding.taskId);
      if (this.table.get(task.binding.taskId) === task) {
        if (task.calls.length > 0) this.end(task, "cancelled", "program ended");
        else {
          this.table.end(task, "completed");
          this.publish({ type: "task.ended", taskId: task.binding.taskId, outcome: "completed" });
          this.close(task);
        }
      }
    }
  }

  async admit(
    target: TaskTarget, callId: string,
    input: { message: string; taskId?: string; model?: string; reasoning?: string; files?: readonly FileRef[]; outputSchema?: Record<string, unknown> },
    identity: TurnIdentity, request: RunToolInput, schedule?: SessionSchedule, oneShot?: AgentTask,
    startTask?: (taskId: string) => void,
    live?: ChildAdmission["live"],
    turnAuth?: () => ChildTurnAuth | undefined,
  ) {
    if (this.callsThisTurn >= MAX_CALLS_PER_TURN ||
        this.historyAtTurnStart + this.programHistory + (this.callsThisTurn + 1) * 128 * 1024 >= MAX_MANAGED_HISTORY_BYTES) {
      throw new Error("This turn has reached its delegation budget.");
    }
    const owner = taskOwner(identity.current);
    const initiator = taskOwner(identity.initiator);
    if (utf8Length(owner) + utf8Length(initiator) > 4096 || utf8Length(JSON.stringify(oneShot === undefined ? [input.message, identity.current, schedule] : [input, identity.current, schedule])) > 16 * 1024) {
      throw new Error("The delegated request exceeds its input limit.");
    }
    if (input.message.trim() === "") throw new Error("A delegated request needs a message.");
    const started = input.taskId === undefined;
    const task = started ? oneShot ?? this.create(target, callId, owner, initiator, request.agent) : this.owned(input.taskId!, identity, target.name);
    if (task === undefined || task.target.agent !== target.agent || (!started && task.oneShot) ||
        task.binding.route !== target.route || task.binding.specialistModel !== target.specialistModel || task.remoteHttp !== target.remoteHttp) {
      throw new Error("UNKNOWN_TASK: no matching task is available.");
    }
    if (!started && this.hasQueuedResult(task.binding.taskId)) throw new Error("The task has an unread result. Wait for it before resuming.");
    if (!started && this.idleExpired(task)) {
      this.end(task, "cancelled", "idle expiry");
      throw new Error("UNKNOWN_TASK: the delegated session expired.");
    }
    const permittedEffort = (effort: string): effort is ModelReasoning =>
      MODEL_REASONING_LEVELS.some((level) => effort === level);
    const { model, reasoning } = input;
    const locked = typeof task.binding.model === "object" ? task.binding.model : undefined;
    const openBinding = locked !== undefined && "open" in locked ? locked : undefined;
    const lockedModel = openBinding?.requested ?? (locked && "key" in locked ? locked.key : undefined);
    if (!started && ((model !== undefined && model !== lockedModel) ||
        (reasoning !== undefined && reasoning !== openBinding?.reasoning))) {
      const label = model !== undefined && model !== lockedModel ? "model" : "reasoning effort";
      if (!wf.patched("lock-delegated-task-model")) {
        throw new Error("A task keeps its starting model. Omit model to continue, or start a new task.");
      }
      const idle = task.calls.length === 0;
      if (idle) this.end(task, "cancelled", `The requested ${label} differs from the task's starting ${label}.`);
      throw new Error(idle
        ? `An agent task keeps the ${label} it started with. This task has ended; start a new task to use another ${label}.`
        : `An agent task keeps the ${label} it started with. Wait for the task to finish or start a new task to use another ${label}.`);
    }
    const resolvesModel = started && target.openModels !== undefined && model !== undefined;
    if (started && target.openModels !== undefined && (model !== undefined || reasoning !== undefined)) {
      if (reasoning !== undefined && !permittedEffort(reasoning)) {
        throw new Error(`Invalid reasoning effort ${JSON.stringify(reasoning)}. Expected one of ${MODEL_REASONING_LEVELS.map((level) => JSON.stringify(level)).join(", ")}.`);
      }
      if (resolvesModel) this.callsThisTurn++;
      const selection = model === undefined ? undefined : await resolveChildModel(target.agent, model, reasoning, request).catch((error: unknown) => {
        if (wf.isCancellation(error)) throw error;
        throw new Error(rootMessage(error));
      });
      task.binding.model = {
        open: true, ...(selection !== undefined && { selection }), ...(model !== undefined && { requested: model }),
        ...(reasoning !== undefined && { reasoning }),
        ...(model !== undefined && target.openModels === "resolver" && { resolver: true }),
      };
    } else if (started) {
      if (reasoning !== undefined) throw new Error(`The "${target.name}" tool does not offer a reasoning effort input.`);
      if (target.models !== undefined) {
        if (model !== undefined) {
          const choice = target.models.find(({ key }) => key === model);
          if (!choice) {
            throw new Error(`The "${target.name}" tool has no model ${JSON.stringify(model)}. Use one of its agent({ models }) keys, or omit model to use the current model.`);
          }
          const { key, revision, selection } = choice;
          task.binding.model = { key, revision, ...(selection !== undefined && { selection }) };
        } else if (target.models.every(({ selection }) => selection === undefined)) {
          if (!request.delegatingModel) throw new Error("Missing the delegating model.");
          task.binding.model = request.delegatingModel;
        }
      } else if (model !== undefined) {
        if (!wf.patched("lock-delegated-task-model")) {
          throw new Error("A task keeps its starting model. Omit model to continue, or start a new task.");
        }
        throw new Error(`The "${target.name}" tool does not offer a model input.`);
      }
    }
    if (task.remoteHttp && task.calls.length > 0) throw new Error("Wait for this remote task before sending another message.");
    if (task.calls.length === 0) this.checkProgramCapacity();
    const call = this.table.admit(task, callId, Date.now() + TASK_CALL_MS);
    if (!resolvesModel) this.callsThisTurn++;
    if (started && !task.oneShot && request.startLabel !== undefined) task.label = request.startLabel;
    const { binding } = task;
    if (started) this.publish({ type: "task.started", taskId: binding.taskId, name: target.name, kind: "agent", startedBy: { callId } });
    if (startTask === undefined) this.publish({ type: "call.started", taskId: binding.taskId, callId });
    else startTask(binding.taskId);
    const preceding = this.pending.get(binding.taskId);
    const admit = wf.CancellationScope.nonCancellable(async () => {
      await preceding?.catch(() => undefined);
      if (this.table.get(binding.taskId) !== task) throw new Error("The delegated task was cancelled.");
      const provenance = turnAuth?.();
      if (provenance !== undefined && utf8Length(JSON.stringify(provenance)) > 16 * 1024) {
        throw new Error("The delegated turn's identity exceeds its input limit.");
      }
      const admission: ChildAdmission = {
        binding, sequence: call.sequence, callId, message: input.message, auth: childAuth(identity.current),
        ...(provenance !== undefined && { turnAuth: provenance }),
        ...(schedule !== undefined && { schedule }),
        ...(input.files !== undefined && { files: [...input.files] }),
        ...(input.outputSchema !== undefined && { outputSchema: input.outputSchema }),
        ...(task.oneShot && { oneShot: true as const }),
        ...(live && { live }),
      };
      if (task.remoteHttp && wf.patched("http-remote-subagent-activities")) {
        const next = task.remote?.next ?? 0;
        const args = [target.agent, admission, { ...request, input: null }] as const;
        const create = task.remote === undefined && wf.patched("idempotent-http-remote-create");
        const scope = create ? await probeRemoteCreate(...args) : undefined;
        if (this.table.get(binding.taskId) !== task) throw new Error("The delegated task was cancelled.");
        const delivery = scope !== undefined ? await retryRemoteCreate(...args, undefined, scope) :
          create ? await admitRemoteChild(...args, undefined, false) : await admitRemoteChild(...args, task.remote);
        task.remote = { sessionId: delivery.sessionId, destination: delivery.destination, next };
        if (this.table.get(binding.taskId) === task) this.followRemote(task, request.agent, admission, delivery, next);
      } else {
        await admitChild(target.agent, admission, request);
      }
      if (this.table.get(binding.taskId) === task) this.open(task);
    });
    this.pending.set(binding.taskId, admit);
    const pause = this.pauses.get(binding.taskId);
    if (pause === undefined) this.startCallTimer(task, call);
    else pause.remaining.set(call.sequence, TASK_CALL_MS);
    try {
      await admit;
      if (!task.opened) throw new Error("The delegated task has ended.");
      return taskReceipt(task, started);
    } catch (error) {
      this.end(task, "failed", task.remoteHttp ? remoteFailure(error) : "The delegated session could not accept the request.");
      throw error;
    } finally {
      if (this.pending.get(binding.taskId) === admit) this.pending.delete(binding.taskId);
    }
  }

  private followRemote(task: AgentTask, parent: string, admission: ChildAdmission, delivery: RemoteDelivery, next: number) {
    const { binding } = task;
    const scope = new wf.CancellationScope();
    this.remoteWaits.set(binding.taskId, scope);
    const call = { binding, callId: admission.callId, sequence: admission.sequence };
    void scope.run(async () => {
      try {
        const result = await waitRemoteChild(parent, task.target.agent, binding, delivery, next);
        task.remote!.next = result.next;
        const usage = this.settle({ ...call, outcome: result.outcome, usage: result.usage });
        this.recordRemoteUsage?.(usage);
      } catch (error) {
        if (!wf.isCancellation(error)) this.settle({ ...call, outcome: { type: "error", message: remoteFailure(error) } });
      } finally {
        this.remoteWaits.delete(binding.taskId);
      }
    });
  }

  private create(target: TaskTarget, callId: string, owner: string, initiator: string, parentAgent: string): AgentTask {
    const taskId = wf.uuid4();
    const childId = wf.uuid4();
    const parent = this.info.workflowId;
    return {
      binding: {
        version: 1, taskId, childId,
        ...(target.route !== undefined && { route: target.route }),
        ...(target.specialistModel !== undefined && { specialistModel: target.specialistModel }),
        parent: { sessionId: this.info.workflowId, callId },
        parentRunId: this.info.firstExecutionRunId,
        workflowId: taskWorkflowId(this.info.firstExecutionRunId, childId),
      },
      target: { name: target.name, agent: target.agent },
      ...(target.remoteHttp && { remoteHttp: true as const }),
      streamParent: sessionNameOfWorkflowId(parent, parentAgent),
      owner, initiator, sequence: 0, touched: Date.now(), opened: false, calls: [],
    };
  }

  private open(task: AgentTask): void {
    if (task.opened) return;
    task.opened = true;
    if (task.remoteHttp) return;
    const { binding } = task;
    this.publish({
      type: "child.opened", name: task.target.name, sessionId: binding.childId,
      owner: { callId: binding.parent.callId },
      stream: childStreamPath(task.streamParent ?? binding.parent.sessionId, binding.parent.callId, binding.childId),
    });
  }

  private activeCall(call: ChildCall) {
    const task = this.table.get(call?.binding?.taskId);
    if (!task || !sameChild(task.binding, call.binding)) return undefined;
    const active = task.calls.find(({ sequence, callId }) => sequence === call.sequence && callId === call.callId);
    if (active !== undefined) return { task, active };
  }

  private startCallTimer(task: AgentTask, call: AgentTask["calls"][number]): void {
    const key = `${task.binding.taskId}:${call.sequence}`;
    const timer = new wf.CancellationScope();
    this.timers.set(key, timer);
    void timer.run(async () => {
      await wf.sleep(Math.max(1, call.deadline - Date.now()));
      if (!this.pauses.has(task.binding.taskId) && this.timers.get(key) === timer) {
        this.end(task, "failed", "The delegated turn timed out.");
      }
    }).catch(() => undefined).finally(() => {
      if (this.timers.get(key) === timer) this.timers.delete(key);
    });
  }

  pauseDeadline(call: ChildCall, requestId: string): void {
    const match = this.activeCall(call);
    if (match === undefined) return;
    const { task } = match;
    const id = task.binding.taskId;
    const existing = this.pauses.get(id);
    if (existing !== undefined) {
      existing.requests.add(requestId);
      return;
    }
    const now = Date.now();
    const remaining = new Map(task.calls.map(({ sequence, deadline }) => [sequence, deadline - now]));
    this.pauses.set(id, { requests: new Set([requestId]), remaining });
    for (const sequence of remaining.keys()) this.timers.get(`${id}:${sequence}`)?.cancel();
  }

  resumeDeadline(call: ChildCall, requestId: string): void {
    const id = call.binding.taskId;
    const pause = this.pauses.get(id);
    if (pause === undefined || !pause.requests.delete(requestId) || pause.requests.size !== 0) return;
    this.pauses.delete(id);
    const task = this.table.get(id);
    if (task === undefined) return;
    for (const active of task.calls) {
      active.deadline = Date.now() + (pause.remaining.get(active.sequence) ?? TASK_CALL_MS);
      this.startCallTimer(task, active);
    }
  }

  hasLiveCall(call: ChildCall): boolean {
    return this.activeCall(call) !== undefined;
  }

  liveCall(call: ChildCall): { name: string; owner: string; deadline: number } | undefined {
    const match = this.activeCall(call);
    if (match === undefined) return undefined;
    const { task, active } = match;
    this.open(task);
    return { name: task.target.name, owner: task.owner, deadline: active.deadline };
  }

  settle(result: ChildSettlement): ChildSettlement["usage"] {
    const outcomeType = result?.outcome?.type;
    if (result?.binding == null || !(outcomeType === "cancelled" ||
        (outcomeType === "reply" && typeof result.outcome.text === "string") ||
        (outcomeType === "error" && typeof result.outcome.message === "string"))) return;
    const task = this.table.settle(result, Date.now());
    if (task === undefined) return;
    this.timers.get(`${task.binding.taskId}:${result.sequence}`)?.cancel();
    this.open(task);
    const outcome = boundedOutcome(result.outcome, task.oneShot);
    if (result.outputOf && outcome.type === "reply") {
      this.publish({ type: "call.settled", taskId: task.binding.taskId, callId: result.callId,
        outcome: "completed", outputOf: result.outputOf });
    } else this.callResult(task, result.callId, outcome);
    if (outcome.type !== "reply") {
      this.end(task, "failed", outcome.type === "error" ? outcome.message : "The delegated turn was cancelled.");
    }
    return result.usage;
  }

  private callResult(task: AgentTask, callId: string, outcome: TaskOutcome): void {
    const taskId = task.binding.taskId;
    const base = { type: "call.settled" as const, taskId, callId };
    const oneShot = this.oneShot.get(taskId);
    if (oneShot !== undefined) oneShot.outcome = outcome;
    if (outcome.type === "cancelled") {
      this.publish({ ...base, outcome: "interrupted" });
      if (this.retainUnread && !task.oneShot) {
        this.recordResult(taskId, task.target.name, task, "failed", "The delegated turn was cancelled.");
      }
      return;
    }
    const output = outcome.type === "reply" ? outcome.data === undefined ? outcome.text : outcome.data : outcome.message;
    const status = outcome.type === "reply" ? "completed" : "failed";
    this.publish(outcome.type === "reply" ? { ...base, outcome: "completed", output } :
      { ...base, outcome: "failed", error: outcome.message });
    if (!task.oneShot) this.recordResult(taskId, task.target.name, task, status, output);
  }

  private recordResult(
    taskId: string, name: string, { owner, initiator }: Pick<AgentTask, "owner" | "initiator">,
    status: "completed" | "failed", output: unknown,
  ): void {
    const { bytes, lines, content } = renderTaskResult(taskId, name, status, output);
    this.results.push({ id: taskId, owner, initiator, status, bytes, lines, message: { role: "user", content } });
  }

  private end(task: AgentTask, outcome: "cancelled" | "failed", reason: string, close = true): void {
    this.pauses.delete(task.binding.taskId);
    const { binding } = task;
    if (this.table.get(binding.taskId) !== task) return;
    for (const call of this.table.end(task, outcome)) {
      this.timers.get(`${binding.taskId}:${call.sequence}`)?.cancel();
      this.callResult(task, call.callId, outcome === "failed" ? { type: "error", message: reason } : { type: "cancelled" });
    }
    this.publish(outcome === "failed"
      ? { type: "task.ended", taskId: binding.taskId, outcome, error: reason }
      : { type: "task.ended", taskId: binding.taskId, outcome, reason });
    if (close) this.close(task, outcome === "cancelled" || outcome === "failed");
  }

  private close(task: AgentTask, cancel = false): void {
    const { binding } = task;
    this.remoteWaits.get(binding.taskId)?.cancel();
    const pending = this.pending.get(binding.taskId);
    const closed = wf.CancellationScope.nonCancellable(async () => {
      await pending?.catch(() => undefined);
      if (task.remoteHttp) {
        if (task.remote !== undefined) {
          const { agent } = task.target;
          await closeRemoteChild(agent.slice(0, agent.lastIndexOf("/subagents/")), agent, binding, task.remote, cancel);
        }
      } else {
        await closeChild(binding);
      }
    }).catch(() => wf.log.warn("teve could not close a delegated session", { taskId: binding.taskId }));
    this.cleanup.add(closed);
    void closed.finally(() => this.cleanup.delete(closed));
  }

  cancel(id: string, identity: TurnIdentity): string {
    if (this.programs.cancel(id, identity)) return renderStoppedTask(id);
    const task = this.owned(id, identity);
    if (task === undefined || this.idleExpired(task) || task.oneShot) throw new Error(`UNKNOWN_TASK: ${renderUnknownCancelTaskError(id)}`);
    if (task.calls.length === 0) return `${id} had no work to stop.`;
    this.end(task, "cancelled", "cancelled by the parent model");
    return renderStoppedTask(id);
  }

  stopWorking(reason: string): void {
    this.programs.stopAll(reason);
    for (const task of this.table.working()) this.end(task, "cancelled", reason);
    if (!this.retainUnread) this.results.length = 0;
  }

  clear(reason: string) {
    this.retainUnread = false;
    this.stopWorking(reason);
    this.offeredResults.length = 0;
    for (const task of this.table.idle()) this.end(task, "cancelled", reason);
    this.table.clearHistory();
    this.hasStarted = false;
  }

  async finish(): Promise<void> {
    if (this.programs.size > 0) await this.programs.finish();
    for (const task of this.table.evictionCandidates()) this.end(task, "cancelled", "idle retention limit");
    if (this.cleanup.size > 0) await Promise.all(this.cleanup);
  }

  canCarry(trim = false): boolean {
    // Results waiting for a model step are live work and are absent from the task carry.
    return !this.ready() && this.programs.size === 0 && this.pending.size === 0 &&
      this.cleanup.size === 0 && this.timers.size === 0 && this.table.canCarry(trim);
  }

  carry(trim = false) {
    return { ...this.table.carry(trim), ...(this.hasStarted && { started: true as const }) };
  }
}
