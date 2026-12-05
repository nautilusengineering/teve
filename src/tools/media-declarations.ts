import { contextScopeValue, withContextScopeValue } from "../sandbox/shims/context.js";
import type { ToolModelOutputPart } from "../vendor/eve/tools/model-output.js";

export type DeclaredToolFile = Extract<ToolModelOutputPart, { type: "file" }>;
const DECLARED_FILES = Symbol.for("teve.declared-tool-files");

export const withDeclaredToolFiles = <T>(files: DeclaredToolFile[], project: () => T) =>
  withContextScopeValue(DECLARED_FILES, files, project);

export function declareToolFile(part: ToolModelOutputPart): ToolModelOutputPart {
  if (part.type === "file") contextScopeValue<DeclaredToolFile[]>(DECLARED_FILES)?.push(part);
  return part;
}
