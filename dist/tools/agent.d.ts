import type { DynamicContext, DynamicModelSelection, ModelReasoning } from "../define.js";
export type AgentToolModel = string | (DynamicModelSelection & {
    description: string;
});
export interface AgentToolResolvedModelSelection {
    readonly model: string;
    readonly reasoning: ModelReasoning;
    readonly modelContextWindowTokens?: number;
}
type AgentToolModelResult = string | DynamicModelSelection | null | undefined;
export type AgentToolModelResolver = (selection: AgentToolResolvedModelSelection, ctx: Omit<DynamicContext, "model">) => AgentToolModelResult | Promise<AgentToolModelResult>;
export type AgentToolModels = Readonly<Record<string, AgentToolModel>> | "*" | AgentToolModelResolver;
export interface AgentToolOptions {
    readonly models?: AgentToolModels;
}
declare const definition: import("../define.js").ToolDefinition<any, unknown>;
/** Delegates a task to a copy of the root agent. */
export declare function agent(options?: AgentToolOptions): typeof definition;
export default definition;
