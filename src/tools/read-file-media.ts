import { contextScopeValue, withContextScopeValue } from "../sandbox/shims/context.js";

const TOOL_MEDIA = Symbol.for("teve.tool-media");

export const toolMediaEnabled = () => contextScopeValue<boolean>(TOOL_MEDIA) === true;
export const withToolMedia = <T>(enabled: boolean, project: () => T) => withContextScopeValue(TOOL_MEDIA, enabled, project);
