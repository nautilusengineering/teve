import { contextScopeValue, withContextScopeValue } from "../sandbox/shims/context.js";
const TOOL_MEDIA = Symbol.for("teve.tool-media");
export const toolMediaEnabled = () => contextScopeValue(TOOL_MEDIA) === true;
export const withToolMedia = (enabled, project) => withContextScopeValue(TOOL_MEDIA, enabled, project);
