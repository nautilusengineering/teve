import type { RunToolInput } from "../activities.js";
import type { ChildAdmission, ChildBinding, RemoteDelivery, RemoteSession, TaskOutcome } from "../execution/tasks/types.js";
import type { AgentRegistry, LoadedAgent } from "../loader.js";
export declare function remoteActivities(registry: AgentRegistry, checkedOffering: (request: RunToolInput) => Promise<LoadedAgent>): {
    admitRemoteChild(agent: string, admission: ChildAdmission, request: RunToolInput, session?: RemoteSession): Promise<RemoteDelivery>;
    waitRemoteChild(parent: string, agent: string, binding: ChildBinding, delivery: RemoteDelivery, next: number): Promise<{
        outcome: TaskOutcome;
        next: number;
    }>;
    closeRemoteChild(parent: string, agent: string, binding: ChildBinding, remote: RemoteSession, cancel: boolean): Promise<void>;
};
