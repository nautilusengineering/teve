import {
  AGENT_SERVE_TOOL_DESCRIPTION, TASK_CANCEL_DESCRIPTION, TASK_CANCEL_TASK_ID_DESCRIPTION,
  TASK_WAIT_DESCRIPTION, TASK_WAIT_TIMEOUT_DESCRIPTION,
} from "./render.js";
import type { ToolManifest } from "../../types.js";
import { agentModelSchema, agentTaskSchema, openAgentModelSchema } from "./schema.js";
import { TASK_CANCEL, TASK_WAIT, type TaskCatalog } from "./types.js";

const TASK_READ = Symbol.for("teve.task-read");

export const markTaskRead = <T extends object>(definition: T): T => Object.assign(definition, { [TASK_READ]: true });
export const isTaskRead = (definition: object): boolean => (definition as { [TASK_READ]?: true })[TASK_READ] === true;

export const approvalExempt = (tool: ToolManifest): boolean =>
  (tool.taskRead === true && !tool.approval) || (tool.workflow !== undefined && tool.workflow !== "agent" && tool.workflow !== "program");

const workflowTool = (name: string, workflow: ToolManifest["workflow"], description: string, inputSchema: Record<string, unknown>): ToolManifest =>
  ({ name, workflow, description, inputSchema, timeout: "5 minutes", retries: 0 });

export const isManagedTaskTool = ({ workflow }: ToolManifest): boolean =>
  workflow === "agent" || workflow === "task-wait" || workflow === "task-cancel" || workflow === "program";

export function taskTools(catalog: TaskCatalog, hasProgram = false): ToolManifest[] {
  const offered = catalog.targets.filter(({ exposed }) => exposed);
  if (offered.length === 0 && !hasProgram) return [];
  return [
    ...offered.map(({ name, description, models, openModels }) => workflowTool(
      name, "agent", `${description.trimEnd()} ${AGENT_SERVE_TOOL_DESCRIPTION}`.trimStart(),
      models !== undefined ? agentModelSchema(models) : openModels !== undefined ? openAgentModelSchema() : agentTaskSchema,
    )),
    workflowTool(TASK_WAIT, "task-wait", TASK_WAIT_DESCRIPTION, {
      type: "object", properties: { timeoutSeconds: { type: "integer", minimum: 1, description: TASK_WAIT_TIMEOUT_DESCRIPTION } },
      additionalProperties: false,
    }),
    workflowTool(TASK_CANCEL, "task-cancel", TASK_CANCEL_DESCRIPTION, {
      type: "object", properties: { taskId: { type: "string", minLength: 1, description: TASK_CANCEL_TASK_ID_DESCRIPTION } },
      required: ["taskId"], additionalProperties: false,
    }),
  ];
}
