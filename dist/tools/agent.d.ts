declare const definition: import("./index.js").ToolDefinition<any, unknown>;
/** Delegates a task to a copy of the root agent. */
export declare function agent(): typeof definition;
export default definition;
