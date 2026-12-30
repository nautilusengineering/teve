import { EVE_SESSION_ROUTE_PATH } from "./vendor/eve/protocol/routes.js";
export const MODEL_REASONING_LEVELS = ["provider-default", "none", "minimal", "low", "medium", "high", "xhigh"];
const DYNAMIC = Symbol.for("teve.dynamic");
/**
 * Builds a definition at the configured turn or model-step cadence. A nullable definition can return
 * null to omit itself.
 */
export function defineDynamic(resolve) {
    return { [DYNAMIC]: true, resolve };
}
export const isDynamic = (value) => typeof value === "object" && value !== null && Reflect.get(value, DYNAMIC) === true;
const AUTHORED_WORKFLOW_TOOL = Symbol.for("teve.authored-workflow-tool");
export function defineRemoteAgent(input) {
    return { ...input, kind: "remote", path: input.path ?? EVE_SESSION_ROUTE_PATH };
}
export function defineQueueAgent(config) {
    return { ...config, kind: "remote" };
}
export const defineAgent = (config) => config;
// eve's mark for a disabled tool. An agent's files import teve from the built package while tests
// run teve from source, and both copies must read the same mark.
const DISABLED_TOOL = Symbol.for("eve.disabled-tool");
/** Removes the optional tool or schedule-tool set named by the file that exports this marker. */
export const disableTool = () => ({ [DISABLED_TOOL]: true });
export const isDisabledTool = (value) => typeof value === "object" && value !== null && Reflect.get(value, DISABLED_TOOL) === true;
export function defineTool(tool) {
    return tool;
}
export function defineWorkflowTool(tool) {
    return Object.assign(tool, { [AUTHORED_WORKFLOW_TOOL]: true });
}
export const isAuthoredWorkflowTool = (value) => typeof value === "object" && value !== null && Reflect.get(value, AUTHORED_WORKFLOW_TOOL) === true;
/** A skill as a module: `skills/<name>.ts` default-exports one, or a `defineDynamic` that returns one. */
export const defineSkill = (skill) => skill;
/** Instructions as a module: `instructions.ts` or a file in `instructions/` default-exports them. */
export const defineInstructions = (instructions) => instructions;
export const defineConfig = (config) => config;
