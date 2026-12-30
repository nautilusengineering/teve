import type { JSONValue } from "ai";
import type { RunToolInput } from "../../activities.js";
import type { ToolAnswer, ToolQuestion } from "../../sandbox/shims/tools.js";
import type { AskedQuestion, SessionEvent, SessionSchedule, TurnIdentity } from "../../types.js";
import type { ProgramOptions } from "../code-mode/tool.js";
import type { TaskRuntime } from "../tasks/runtime.js";
import type { ChildTurnAuth, TaskTarget } from "../tasks/types.js";
export interface ProgramTools {
    catalog: import("../code-mode/types.js").ProgramToolCatalog;
    call(target: string, input: JSONValue, callId: string, taskId: string): Promise<JSONValue>;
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
    callAgent?: (callId: string, request: Extract<import("../code-mode/types.js").ProgramHostAction, {
        kind: "agent";
    }>) => Promise<JSONValue>;
}
export declare function executeProgramTool(options: ProgramOptions, js: string, request: RunToolInput, { runtime, identity, targets, schedule, ask, publish, cancelled, startTask, callAgent, liveDelegation, childTurnAuth, programTools, pinOffering }: ProgramTurn): Promise<JSONValue>;
export {};
