export { toolOutput, toolOutputPart } from "../../vendor/eve/tools/model-output-builders.js";
export function defineJsonSchema(schema, check) {
    return { jsonSchema: schema, check };
}
export function prepareJsonSchema(schema, prepare) {
    return { jsonSchema: schema, prepare };
}
export const defineTool = (definition) => definition;
export const frameworkTool = (definition) => definition;
export const interactionOnly = (execute) => execute;
export const promotesToTask = (execute) => execute;
export const defineWorkflowTool = (definition) => definition;
export async function executeSleepTool() {
    throw new Error("teve runs sleep in the session workflow.");
}
export function toolLabel(verb, value) {
    if (typeof value !== "string" && typeof value !== "number")
        return verb;
    const detail = String(value).trim();
    return detail === "" ? verb : `${verb} ${detail}`;
}
export function serializeOutputSchema(source) {
    if (source === null || source === undefined)
        return source;
    throw new Error("A teve session takes no output schema.");
}
const isToolSchema = (source) => typeof source.jsonSchema === "object" && source.jsonSchema !== null;
const isStandardJsonSchema = (source) => typeof source["~standard"]?.jsonSchema?.input === "function";
export const toInputSchema = (source) => source;
export const serializeInputSchema = (source) => isToolSchema(source)
    ? source.jsonSchema
    : isStandardJsonSchema(source)
        ? source["~standard"].jsonSchema.input({ target: "draft-2020-12" })
        : source;
/**
 * Copied from tools/schema.ts in vercel/eve@08034cde67d2.
 * Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
 */
export function* followRefs(root, schema) {
    const seen = new Set();
    let node = schema;
    while (typeof node === "object" && node !== null && !Array.isArray(node) && !seen.has(node)) {
        seen.add(node);
        yield node;
        node = resolveLocalRef(root, node.$ref);
    }
}
function resolveLocalRef(root, ref) {
    if (typeof ref !== "string" || (ref !== "#" && !ref.startsWith("#/")))
        return undefined;
    let node = root;
    const segments = ref === "#" ? [] : ref.slice(2).split("/").map((segment) => decodeURIComponent(segment).replace(/~1/g, "/").replace(/~0/g, "~"));
    for (const segment of segments) {
        if (typeof node !== "object" || node === null || !Object.hasOwn(node, segment))
            return undefined;
        node = node[segment];
    }
    return node;
}
