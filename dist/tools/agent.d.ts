import type { DynamicModelSelection } from "../define.js";
type ModelOption = string | (DynamicModelSelection & {
    description: string;
});
declare const definition: import("../define.js").ToolDefinition<any, unknown>;
/** Delegates a task to a copy of the root agent. */
export declare function agent(options?: {
    models: Readonly<Record<string, ModelOption>>;
}): typeof definition;
export default definition;
