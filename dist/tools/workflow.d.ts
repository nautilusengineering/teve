export interface WorkflowToolOptions {
    readonly maxSubagents?: number;
    readonly mode?: "task" | "execute";
    readonly tools?: boolean;
}
export interface WorkflowToolInput {
    readonly js: string;
}
/** Runs a model-written JavaScript program in the session workflow. */
export declare function workflow(options?: WorkflowToolOptions): import("./index.js").ToolDefinition<any, unknown>;
