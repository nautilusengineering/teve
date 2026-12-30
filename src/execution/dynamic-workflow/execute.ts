import * as wf from "@temporalio/workflow";
import type { JSONValue } from "ai";
import type { RunToolInput } from "../../activities.js";
import type { ToolAnswer, ToolQuestion } from "../../sandbox/shims/tools.js";
import type { AskedQuestion, SessionEvent, SessionSchedule, TurnIdentity } from "../../types.js";
import { toAskQuestionOutput } from "../../vendor/eve/tools/provided/ask-question-body.js";
import type { ProgramOptions } from "../code-mode/tool.js";
import type { TaskRuntime } from "../tasks/runtime.js";
import type { ChildTurnAuth, TaskTarget } from "../tasks/types.js";
import { driveProgram } from "./workflow.js";

export interface ProgramTools {
  catalog: import("../code-mode/types.js").ProgramToolCatalog;
  call(target: string, input: JSONValue, callId: string): Promise<JSONValue>;
}

interface ProgramTurn {
  runtime: TaskRuntime;
  identity: TurnIdentity;
  targets: TaskTarget[];
  schedule?: SessionSchedule;
  ask(call: Pick<AskedQuestion, "callId" | "tool">, question: ToolQuestion): Promise<ToolAnswer>;
  publish(event: SessionEvent): void;
  cancelled(): boolean;
  programTools?: ProgramTools;
  pinOffering?: (offering: NonNullable<RunToolInput["offering"]>) => () => void;
  childTurnAuth?: () => ChildTurnAuth | undefined;
  liveDelegation?: () => import("../tasks/types.js").ChildAdmission["live"];
  startTask?: (taskId: string) => void;
  callAgent?: (callId: string, request: Extract<import("../code-mode/types.js").ProgramHostAction, { kind: "agent" }>) => Promise<JSONValue>;
}

export function executeProgramTool(
  options: ProgramOptions, js: string, request: RunToolInput,
  { runtime, identity, targets, schedule, ask, publish, cancelled, startTask, callAgent, liveDelegation, childTurnAuth, programTools, pinOffering }: ProgramTurn,
): Promise<JSONValue> {
  const startedAtMs = Date.now();
  runtime.checkProgramCapacity();
  return runtime.programs.run(request.tool, request.callId, identity, { ...options, label: request.startLabel }, (programId, progress) => {
    const release = request.offering === undefined ? undefined : pinOffering?.(request.offering);
    const result = driveProgram({
      programId, step: 0, js, startedAtMs, maxSubagents: options.maxSubagents,
      agents: Object.fromEntries(targets.map(({ name, description }) => [name, { description }])),
      ...(options.tools && programTools !== undefined && { tools: programTools.catalog }),
    }, {
      reserveHistory: (bytes) => runtime.reserveProgramHistory(bytes),
      progress,
      async dispatch(host) {
        const callId = `${programId}:${host.index}`;
        if (host.kind === "sleep") {
          await wf.sleep(Math.ceil(host.seconds * 1000));
          return { waitedSeconds: host.seconds };
        }

        if (host.kind === "tool") {
          if (!options.tools || programTools === undefined) throw new Error("Tools are unavailable in this program.");
          return await programTools.call(host.target, host.input, `${request.callId}:${host.index}`);
        }
        if (host.kind === "agent" && callAgent !== undefined) return await callAgent(callId, host);
        const call = { callId, tool: host.kind === "agent" ? host.target : request.tool };
        publish({
          type: "tool.call", ...call,
          ...(host.kind === "agent" ? { input: host.input, delegated: true } : { input: host.request }),
        });
        try {
          if (host.kind === "agent") {
            const target = targets.find(({ name }) => name === host.target);
            if (target === undefined) throw new Error("This subagent is unavailable.");
            return await runtime.callProgramChild(target, callId, host.input, identity, { ...request, input: null }, schedule, undefined, liveDelegation?.(), childTurnAuth);
          }

          const { display, ...question } = host.request;
          const answer = await ask(call, { ...question, display: display === "confirmation" ? "select" : display });
          publish({ type: "tool.result", ...call, output: toAskQuestionOutput(answer) });
          return answer;
        } catch (error) {
          if (!wf.isCancellation(error)) {
            publish({ type: "tool.error", ...call, message: error instanceof Error ? error.message : String(error) });
          } else if (host.kind === "ask" && !cancelled()) {
            publish({ type: "tool.result", ...call, output: { interrupted: true } });
          }
          throw error;
        }
      },
    });
    return release === undefined ? result : result.finally(release);
  }, startTask);
}
