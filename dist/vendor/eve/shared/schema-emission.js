import { parseJsonObject } from "./json.js";
const JSON_SCHEMA_TARGET = "draft-07";
const emittedSchemaCache = {
    input: new WeakMap(),
    output: new WeakMap(),
};
export function serializeOutputSchema(source) {
    if (source === null || source === undefined)
        return source;
    return emitJsonSchema(source, "output");
}
export function emitJsonSchema(source, direction) {
    const standard = getStandardSchemaProperties(source);
    if (standard === undefined)
        return withoutSchemaVersion(parseJsonObject(source));
    const key = source;
    const cache = emittedSchemaCache[direction];
    let cached = cache.get(key);
    if (cached === undefined) {
        const emit = readJsonSchemaEmitter(standard, direction);
        if (emit === undefined)
            throw new Error(describeMissingEmitter(standard));
        cached = withoutSchemaVersion(parseJsonObject(emit({ target: JSON_SCHEMA_TARGET })));
        cache.set(key, cached);
    }
    return structuredClone(cached);
}
export function readJsonSchemaEmitter(standard, direction) {
    const jsonSchema = standard.jsonSchema;
    if (typeof jsonSchema !== "object" || jsonSchema === null)
        return undefined;
    const emit = jsonSchema[direction];
    return typeof emit === "function" ? emit : undefined;
}
export function getStandardSchemaProperties(value) {
    if (typeof value !== "function" && (typeof value !== "object" || value === null))
        return undefined;
    if (!("~standard" in value))
        return undefined;
    const standard = value["~standard"];
    return typeof standard === "object" && standard !== null
        ? standard
        : undefined;
}
function describeMissingEmitter(standard) {
    const vendor = typeof standard.vendor === "string" ? standard.vendor : "unknown";
    if (vendor === "zod") {
        return "Zod 3 cannot emit an output JSON Schema. Upgrade to Zod 4 or provide a plain JSON Schema object.";
    }
    return `Standard Schema vendor "${vendor}" does not support JSON Schema conversion. Provide a Standard Schema implementation with JSON Schema conversion or a plain JSON Schema object.`;
}
function withoutSchemaVersion(schema) {
    const { $schema: _schemaVersion, ...canonical } = schema;
    return canonical;
}
