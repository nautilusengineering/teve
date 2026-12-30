import { type DefinedModel } from "./model-credentials.js";
import { type SessionUsageLimitConfig } from "./session-budget.js";
import { type ProjectInstructions } from "./extensions.js";
import type { ChildBinding } from "./execution/tasks/types.js";
import { type ModelMessage, type Schema } from "ai";
import { type AgentConfig, type RemoteAgentDefinition, type QueueAgentDefinition, type Dynamic, type DynamicContext, type TeveConfig, type ToolDefinition, type ClientToolDefinition, type WorkflowToolDefinition } from "./define.js";
import { type KeepWarmSettings } from "./keep-warm.js";
import { type AgentPromptCacheDefinition } from "./prompt-cache.js";
import { type ChannelDefinition } from "./channels/shims/channel.js";
import type { ResolvedConnectionDefinition } from "./connections/shims/eve.js";
import { AgentSandbox } from "./sandbox/runtime.js";
import { type MemoryDefinition } from "./memory.js";
import { type LoadedHook } from "./hooks/runtime.js";
import { type FixedSchedule, type LoadedSchedules } from "./schedules/load.js";
import { type AgentManifest, type DeferredTarget, type TurnRef } from "./types.js";
import { type TaskTarget } from "./execution/tasks/types.js";
export interface Skill {
    name: string;
    description: string;
    content: string;
    dir?: string;
}
type AuthoredTool = ToolDefinition | WorkflowToolDefinition | ClientToolDefinition;
type DeferredTool = LoadedTool & {
    definition: ToolDefinition | WorkflowToolDefinition;
    inputSchema: Record<string, unknown>;
};
export interface LoadedTool {
    definition: AuthoredTool;
    schema: Schema<unknown>;
    source?: string;
    builtin?: boolean;
}
export interface LoadedAgent {
    sessionUsageLimit?: SessionUsageLimitConfig | false;
    approval?: AgentConfig["approval"];
    rootApproval?: AgentConfig["approval"];
    approvalRevision(): string;
    approvalPolicyDigest?: string;
    manifest: AgentManifest;
    authRevision?: string;
    credentialedModel?: DefinedModel;
    channels: Map<string, ChannelDefinition<any, any>>;
    connections: ResolvedConnectionDefinition[];
    dynamicConnectionSources?: readonly string[];
    schedules: Map<string, LoadedSchedules>;
    fixedSchedules: Map<string, FixedSchedule>;
    deferred: Map<string, DeferredTool>;
    tools: Map<string, LoadedTool>;
    skills: Skill[];
    sandbox?: AgentSandbox;
    dynamicToolSandbox?: () => AgentSandbox;
    hasDynamicTools?: true;
    memory: Map<string, MemoryDefinition>;
    hooks: LoadedHook[];
    projectInstructions?: ProjectInstructions;
    promptCache?: AgentPromptCacheDefinition;
    keepWarm?: KeepWarmSettings;
    toolSourceDigest?: (source: string) => string | undefined;
    toolBundleDigest?: (source: string) => string | undefined;
    dynamic?: {
        cadence: "turn" | "step";
        revision: string;
        perStep?: boolean;
        prepare?: boolean;
        stop?: boolean;
    };
    prepareStep?: AgentConfig["prepareStep"];
    stopWhen?: AgentConfig["stopWhen"];
    resolve?: (turn: DynamicTurn, model?: ChildBinding["model"]) => Promise<LoadedAgent>;
    children?: Map<string, LoadedAgent>;
    dynamicSpecialist?: Dynamic<unknown>;
    remoteAgents?: ReadonlyMap<string, QueueAgentDefinition>;
    httpAgents?: ReadonlyMap<string, RemoteAgentDefinition>;
    specialist?: Pick<TaskTarget, "description" | "exposed">;
}
export interface DynamicTurn {
    context: Omit<DynamicContext, "memo" | "model">;
    memo(file: string): DynamicContext["memo"];
    log(message: string): void;
    optedIn?: boolean;
    specialistModel?: string;
    restore?: {
        source: string;
        model: string;
        sandbox?: boolean;
    };
}
export interface ResolveTurn {
    loaded?: {
        name: string;
        agent: LoadedAgent;
    };
    child?: ChildBinding;
    sessionId: string;
    turn: TurnRef;
    messages(): Promise<ModelMessage[]>;
    abortSignal: AbortSignal;
    dynamic?: DynamicTurn;
}
export declare function toSchema(input: ToolDefinition["inputSchema"]): Schema<unknown>;
export declare function activityLabelOf(definition: AuthoredTool): {
    activityLabel: "hidden";
} | {
    activityLabel: "dynamic";
} | {
    activityLabel?: undefined;
};
export declare function checkEndsTurn(definition: AuthoredTool, label: string, harness: AgentConfig["harness"]): void;
export declare function endsTurnMode(definition: AuthoredTool, applies: boolean): DeferredTarget["endsTurn"];
export declare const endsTurnDescription: (description: string, endsTurn: boolean) => string;
/** Loads the optional `teve.config.ts` from the project root. */
export declare function loadConfig(root: string): Promise<TeveConfig>;
/**
 * The agents a worker serves. Activities read from it on every call, so
 * `load()` after a file change takes effect without restarting the worker.
 */
export declare class AgentRegistry {
    readonly root: string;
    private agents;
    private resolved;
    private memos;
    /**
     * The address that a browser reaches this project's routes at. A sign-in's
     * callback URL starts with it. `teve dev` sets it to its own server, and
     * `TEVE_PUBLIC_URL` overrides it.
     */
    publicUrl: string | undefined;
    log: (message: string) => void;
    constructor(root: string);
    prepareSandboxes(): Promise<void>;
    /**
     * Loads every agent from disk and returns one message per agent that failed.
     * A failed agent keeps its last good version, so a typo during `teve dev`
     * does not break sessions that are running.
     */
    load(): Promise<string[]>;
    resolve(name: string, at: ResolveTurn): Promise<LoadedAgent>;
    private memo;
    get(name: string): LoadedAgent;
    /** Channel discovery for agents loaded from disk. Virtual agents can supply their own channel mapping. */
    channelsFor(name: string): LoadedAgent["channels"];
    names(): string[];
}
export {};
