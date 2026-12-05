import { contextScopeValue, withContextScopeValue } from "../sandbox/shims/context.js";
const DECLARED_FILES = Symbol.for("teve.declared-tool-files");
export const withDeclaredToolFiles = (files, project) => withContextScopeValue(DECLARED_FILES, files, project);
export function declareToolFile(part) {
    if (part.type === "file")
        contextScopeValue(DECLARED_FILES)?.push(part);
    return part;
}
