import { agentTaskSchema } from "../execution/tasks/schema.js";
import { workflowTool } from "../sandbox/builtin-tools.js";

const definition = workflowTool("agent", {
  description: "Delegate work to a copy of this agent. Pass a taskId to continue the same conversation.",
  inputSchema: agentTaskSchema,
  execute() { throw new Error("The session workflow runs agent."); },
});

/** Delegates a task to a copy of the root agent. */
export function agent(): typeof definition {
  return definition;
}

export default definition;
