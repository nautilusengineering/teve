import type { RunToolInput } from "../activities.js";
import type { ChildAdmission, ChildBinding, RemoteCreateScope, RemoteDelivery, RemoteSession, TaskOutcome } from "../execution/tasks/types.js";
import { type TokenUsage } from "../session-budget.js";
import type { AgentRegistry, LoadedAgent } from "../loader.js";
export declare function remoteActivities(registry: AgentRegistry, checkedOffering: (request: RunToolInput) => Promise<LoadedAgent>): {
    probeRemoteCreate(agent: string, admission: ChildAdmission, request: RunToolInput): Promise<RemoteCreateScope | undefined>;
    admitRemoteChild(agent: string, admission: ChildAdmission, request: RunToolInput, session?: RemoteSession, create?: RemoteCreateScope | false): Promise<RemoteDelivery>;
    waitRemoteChild(parent: string, agent: string, binding: ChildBinding, delivery: RemoteDelivery, next: number): Promise<{
        outcome: TaskOutcome;
        next: number;
        usage?: TokenUsage;
    }>;
    closeRemoteChild(parent: string, agent: string, binding: ChildBinding, remote: RemoteSession, cancel: boolean): Promise<void>;
};
