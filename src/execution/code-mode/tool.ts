import type { ToolDefinition } from "../../define.js";
import { workflowTool } from "../../sandbox/builtin-tools.js";

const PROGRAM = Symbol.for("teve.workflow-program");

export interface ProgramOptions {
  version: 1;
  mode: "task" | "execute";
  maxSubagents: number;
  tools?: true;
}

export const programOptions = (definition: object): ProgramOptions | undefined =>
  (definition as { [PROGRAM]?: ProgramOptions })[PROGRAM];

export function programDefinition(options: ProgramOptions, description: string): ToolDefinition {
  return Object.assign(workflowTool("program", {
    description,
    inputSchema: {
      type: "object",
      properties: { js: { type: "string", description: "The JavaScript function body, without a function declaration." } },
      required: ["js"],
      additionalProperties: false,
    },
    execute() { throw new Error("The session workflow runs this program."); },
  }), { [PROGRAM]: options });
}
