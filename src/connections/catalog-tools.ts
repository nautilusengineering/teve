export const SEARCH_TOOL_NAME = "teve__search";
export const CALL_TOOL_NAME = "teve__tool";
export const SKILL_TOOL_NAME = "teve__skill";
export { STOP_SUBSCRIPTION_TOOL_NAME, SUBSCRIBE_TOOL_NAME } from "../subscriptions/types.js";

export const SKILL_ENTRY_NAME = "eve:load-skill";

export function catalogCallName(input: unknown): string | undefined {
  return input !== null && typeof input === "object" && "name" in input && typeof input.name === "string"
    ? input.name : undefined;
}
