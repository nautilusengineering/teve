import type { TokenUsage } from "../../session-budget.js";
import type { JSONValue } from "ai";
import type { DynamicModelSelection, ModelReasoning } from "../../define.js";
import type { FileRef, SessionSchedule, TurnOutcome } from "../../types.js";
import type { PendingInteraction } from "../../interactions.js";
import type { Answer } from "../../vendor/eve/protocol/session-events/families/response.js";
import type { InteractionOutcome } from "../../vendor/eve/protocol/session-events/families/interaction.js";
import type { SessionAuthContext } from "../../channels/shims/channel.js";
export interface TaskTarget {
    remoteHttp?: true;
    specialistModel?: string;
    route?: string;
    name: string;
    description: string;
    agent: string;
    exposed: boolean;
    models?: (RecordedModelOption & {
        description: string;
    })[];
    openModels?: "any" | "resolver";
}
interface RecordedModelOption {
    key: string;
    revision: string;
    selection?: DynamicModelSelection;
}
export interface TaskCatalog {
    version: 1;
    targets: TaskTarget[];
    dynamic?: true;
    historyBytes?: number;
    dynamicModels?: true;
}
export interface ParentSession {
    sessionId: string;
    callId: string;
}
export interface ChildBinding {
    specialistModel?: string;
    route?: string;
    version: 1;
    parent: ParentSession;
    taskId: string;
    childId: string;
    workflowId: string;
    parentRunId: string;
    model?: string | RecordedModelOption | OpenModelBinding;
}
export interface OpenModelBinding {
    open: true;
    requested?: string;
    reasoning?: ModelReasoning;
    selection?: DynamicModelSelection;
    resolver?: true;
}
export interface ChildSteering {
    generation: number;
    steeredBy: SessionAuthContext[];
    steeredByUnidentified?: true;
}
export interface ChildTurnAuth extends ChildSteering {
    initiator: SessionAuthContext | null;
    requester: SessionAuthContext | null;
}
export interface ChildAdmission {
    binding: ChildBinding;
    sequence: number;
    callId: string;
    message: string;
    auth: SessionAuthContext | null;
    turnAuth?: ChildTurnAuth;
    schedule?: SessionSchedule;
    outputSchema?: Record<string, unknown>;
    files?: FileRef[];
    oneShot?: true;
    live?: {
        interactions: boolean;
        sessionDeadlines?: true;
    };
}
export interface RemoteSession {
    sessionId: string;
    destination: string;
}
export interface RemoteCreateScope {
    destination: string;
    scope: string;
}
export interface RemoteDelivery extends RemoteSession {
    deliveryId: string;
}
export type TaskOutcome = Extract<TurnOutcome, {
    type: "reply" | "error" | "cancelled";
}>;
export interface ChildSettlement {
    usage?: TokenUsage;
    binding: ChildBinding;
    sequence: number;
    callId: string;
    outcome: TaskOutcome;
    outputOf?: {
        callId: string;
    };
}
export type ChildCall = Pick<ChildAdmission, "binding" | "sequence" | "callId">;
export type ChildInteractionNotice = {
    admission: ChildCall;
    id: string;
} & ({
    kind: "opened";
    pending: PendingInteraction;
} | {
    kind: "settled";
    outcome: InteractionOutcome;
    responseId?: string;
    usage?: TokenUsage;
} | {
    kind: "acknowledged";
    responseId: string;
    accepted: boolean;
});
export interface ChildResponse {
    admission: ChildCall;
    answer: Answer;
    auth: SessionAuthContext;
    responseId: string;
    ephemeralContext?: readonly string[];
}
export declare const RELAY_ID_PREFIX = "child_interaction_";
export declare const CHILD_INTERACTION = "teve.tasks.interaction.v1";
export declare const CHILD_RESPONSE = "teve.tasks.response.v1";
export declare const CHILD_INTERACTION_CLOSE = "teve.tasks.interaction.close.v1";
export interface ChildInteractionClose {
    admission: ChildCall;
    id: string;
    outcome: "withdrawn" | "expired";
    reason?: "capacity" | "id-conflict";
}
export type TaskEvent = {
    type: "task.started";
    taskId: string;
    name: string;
    kind: "agent" | "tool";
    startedBy: {
        callId: string;
    };
} | {
    type: "call.progress";
    callId: string;
    taskId?: string;
    output: JSONValue;
    label?: string;
} | {
    type: "call.started";
    taskId: string;
    callId: string;
} | {
    type: "child.opened";
    sessionId: string;
    name: string;
    stream: string;
    owner: {
        callId: string;
    };
} | ({
    type: "call.settled";
    taskId: string;
    callId: string;
} & ({
    outcome: "completed";
    output: unknown;
    label?: string;
} | {
    outcome: "completed";
    outputOf: {
        callId: string;
    };
} | {
    outcome: "failed";
    error: string;
} | {
    outcome: "interrupted";
})) | ({
    type: "task.ended";
    taskId: string;
} & ({
    outcome: "completed";
} | {
    outcome: "cancelled";
    reason: string;
} | {
    outcome: "failed";
    error: string;
}));
export type ChildOpened = Extract<TaskEvent, {
    type: "child.opened";
}>;
export declare const CHILD_ADMIT = "teve.tasks.admit.v1";
export declare const CHILD_SETTLE = "teve.tasks.settle.v1";
export declare const CHILD_CLOSE = "teve.tasks.close.v1";
export declare const CHILD_EXPIRED = "teve.tasks.expired.v1";
export declare const TASK_BINDING_QUERY = "teve.tasks.binding.v1";
export declare const CHILD_PARENT_STEERING_QUERY = "teve.tasks.parent-steering.v1";
export declare const CHILD_BINDING_QUERY = "teve.tasks.child.v1";
export declare const TASK_WAIT = "eve__task_wait";
export declare const TASK_CANCEL = "eve__task_cancel";
export declare const TASK_IDLE_MS: number;
export declare const TASK_CALL_MS: number;
export {};
