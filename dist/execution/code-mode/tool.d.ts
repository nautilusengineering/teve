import type { ToolDefinition } from "../../define.js";
export interface ProgramOptions {
    version: 1;
    mode: "task" | "execute";
    maxSubagents: number;
    tools?: true;
}
export declare const programOptions: (definition: object) => ProgramOptions | undefined;
export declare function programDefinition(options: ProgramOptions, description: string): ToolDefinition;
