import type { ModelReasoning } from "../define.js";
import type { RunToolInput } from "../activities.js";
import type { AgentRegistry, LoadedAgent } from "../loader.js";
import { type ChildAdmission, type ChildBinding, type ChildCall, type ChildSteering } from "../execution/tasks/types.js";
export declare function delegatedActivities(registry: AgentRegistry, checkedOffering: (request: RunToolInput) => Promise<LoadedAgent>): {
    resolveChildModel(agent: string, model: string, reasoning: ModelReasoning | undefined, request: RunToolInput): Promise<import("../define.js").DynamicModelSelection>;
    admitChild(agent: string, admission: ChildAdmission, request: RunToolInput): Promise<void>;
    readParentSteering(call: ChildCall, after: number): Promise<ChildSteering>;
    closeChild(binding: ChildBinding): Promise<void>;
};
