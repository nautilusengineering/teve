import type { SessionAuthContext } from "../channels/shims/channel.js";
import { type Dynamic, type DynamicContext, type RemoteAgentDefinition } from "../define.js";
import type { TaskTarget } from "../execution/tasks/types.js";
export declare function readRemoteAgent(value: unknown, file: string): RemoteAgentDefinition;
export declare function allowsRemote(route: RemoteAgentDefinition, auth: SessionAuthContext | null): boolean;
export declare function routeId(route: RemoteAgentDefinition): string;
export interface ConditionalAgent {
    name: string;
    agent: string;
    file: string;
    definition: Dynamic<unknown> | RemoteAgentDefinition;
    remote?: true;
}
export declare function resolveSpecialist(source: ConditionalAgent, context: DynamicContext, routes: Map<string, RemoteAgentDefinition>): Promise<TaskTarget | undefined>;
