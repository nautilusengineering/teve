import type { SessionAuthContext } from "../channels/shims/channel.js";
import { type Dynamic, type DynamicContext, type QueueAgentDefinition, type RemoteAgentDefinition } from "../define.js";
import type { TaskTarget } from "../execution/tasks/types.js";
export declare function readQueueAgent(value: unknown, file: string): QueueAgentDefinition;
export declare function allowsRemote(route: QueueAgentDefinition, auth: SessionAuthContext | null): boolean;
export declare function routeId(route: QueueAgentDefinition): string;
export interface ConditionalAgent {
    name: string;
    agent: string;
    file: string;
    definition: Dynamic<unknown> | QueueAgentDefinition;
    remote?: true;
}
export declare function resolveSpecialist(source: ConditionalAgent, context: DynamicContext, routes: Map<string, QueueAgentDefinition>): Promise<TaskTarget | undefined>;
export declare function readHttpAgent(value: unknown, file: string): RemoteAgentDefinition;
