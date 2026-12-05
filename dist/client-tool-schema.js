import { utf8Length } from "./shared.js";
import { schemaProblem } from "./json-schema.js";
export const CLIENT_TOOL_BYTES = 64 * 1024;
export const CLIENT_TOOL_TURN_BYTES = 512 * 1024;
const forbiddenKeys = new Set(["__proto__", "prototype", "constructor"]);
const dataUrl = /^data:(?:[\w!$&'*+.^`|~-]+\/[\w!$&'*+.^`|~-]+)?(?:;[\w!$&'*+.^`|~-]+=[^;,\s]+)*(?:;base64)?,[^\s]*$/i;
export function clientJson(value, label, limit = CLIENT_TOOL_BYTES, result = false) {
    let nodes = 0;
    let contentBytes = 0;
    const charge = (entry) => {
        if (entry.length > limit || (contentBytes += utf8Length(JSON.stringify(entry))) > limit) {
            throw new Error(`${label} exceeds the ${limit / 1024} KiB limit.`);
        }
    };
    const visit = (entry, depth) => {
        if (++nodes > 8192 || depth > 24)
            throw new Error(`${label} is too complex.`);
        if (entry === null || typeof entry === "boolean" || (typeof entry === "number" && Number.isFinite(entry)))
            return;
        if (typeof entry === "string") {
            charge(entry);
            if (result && dataUrl.test(entry))
                throw new Error(`${label} cannot include a data URL.`);
            return;
        }
        if (Array.isArray(entry)) {
            if (entry.length >= 8192 || Reflect.ownKeys(entry).length !== entry.length + 1) {
                throw new Error(`${label} must be a dense JSON array.`);
            }
            for (let index = 0; index < entry.length; index++) {
                const item = Object.getOwnPropertyDescriptor(entry, index);
                if (!item || !("value" in item))
                    throw new Error(`${label} must be a dense JSON array.`);
                visit(item.value, depth + 1);
            }
            return;
        }
        if (typeof entry !== "object" || entry === null ||
            (Object.getPrototypeOf(entry) !== Object.prototype && Object.getPrototypeOf(entry) !== null)) {
            throw new Error(`${label} must be JSON.`);
        }
        for (const key of Reflect.ownKeys(entry)) {
            if (typeof key !== "string" || forbiddenKeys.has(key))
                throw new Error(`${label} contains a reserved property name.`);
            const item = Object.getOwnPropertyDescriptor(entry, key);
            if (!item.enumerable || !("value" in item))
                throw new Error(`${label} must be JSON.`);
            charge(key);
            visit(item.value, depth + 1);
        }
    };
    visit(value, 0);
    const serialized = JSON.stringify(value);
    const bytes = utf8Length(serialized);
    if (bytes > limit)
        throw new Error(`${label} exceeds the ${limit / 1024} KiB limit.`);
    return { value: JSON.parse(serialized), bytes };
}
const typeKeywords = {
    object: ["properties", "required", "additionalProperties"],
    array: ["items", "minItems", "maxItems"],
    string: ["minLength", "maxLength"],
    boolean: [],
    null: [],
    number: ["minimum", "exclusiveMinimum", "maximum"],
    integer: ["minimum", "exclusiveMinimum", "maximum"],
};
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
export function clientSchema(schema, label) {
    const checked = clientJson(schema, label).value;
    const read = (node, at) => {
        if (!record(node))
            throw new Error(`${at} must be a JSON Schema object.`);
        const type = node.type;
        if (type !== undefined && (typeof type !== "string" || !Object.hasOwn(typeKeywords, type))) {
            throw new Error(`${at}.type is unsupported.`);
        }
        const allowed = ["type", "enum", "description", "title", ...(typeof type === "string" ? typeKeywords[type] : [])];
        for (const [key, value] of Object.entries(node)) {
            const field = `${at}.${key}`;
            if (!allowed.includes(key))
                throw new Error(`${field} is an unsupported schema keyword.`);
            const invalid = () => { throw new Error(`${field} has an invalid value.`); };
            switch (key) {
                case "properties":
                    if (!record(value))
                        throw new Error(`${field} must be an object.`);
                    for (const [property, definition] of Object.entries(value))
                        read(definition, `${field}.${property}`);
                    break;
                case "items":
                    read(value, field);
                    break;
                case "required":
                    if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" || forbiddenKeys.has(entry)) ||
                        new Set(value).size !== value.length)
                        invalid();
                    break;
                case "additionalProperties":
                    if (typeof value !== "boolean")
                        invalid();
                    break;
                case "enum":
                    if (!Array.isArray(value) || value.length === 0 || new Set(value).size !== value.length ||
                        value.some((entry) => entry !== null && typeof entry === "object"))
                        invalid();
                    break;
                case "title":
                case "description":
                    if (typeof value !== "string")
                        invalid();
                    break;
                case "minItems":
                case "maxItems":
                case "minLength":
                case "maxLength":
                    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
                        invalid();
                    break;
                case "minimum":
                case "exclusiveMinimum":
                case "maximum":
                    if (typeof value !== "number")
                        invalid();
                    break;
            }
        }
    };
    read(checked, label);
    return checked;
}
export function authoredClientSchema(schema, label) {
    const checked = clientJson(schema, label).value;
    if (!record(checked))
        throw new Error(`${label} must be a JSON Schema object.`);
    const { $schema: dialect, ...rest } = checked;
    if (dialect !== undefined && dialect !== "http://json-schema.org/draft-07/schema#" &&
        dialect !== "https://json-schema.org/draft/2020-12/schema") {
        throw new Error(`${label} uses an unsupported JSON Schema dialect.`);
    }
    return clientSchema(rest, label);
}
export function clientToolValue(schema, input, label, result = false) {
    const json = clientJson(input, label, undefined, result);
    const problem = schemaProblem(schema, json.value, label, true);
    if (problem !== undefined)
        throw new Error(problem);
    return json;
}
const reservedNames = new Set(["agent", "workflow", "ask_question", "no_reply", "sleep", "load_skill", "read_task"]);
const declarationFields = new Set(["name", "description", "inputSchema", "outputSchema"]);
export function clientToolDeclarations(input) {
    const declarations = clientJson(input, "Client tool declarations").value;
    if (!Array.isArray(declarations) || declarations.length < 1 || declarations.length > 16) {
        throw new Error("Declare between 1 and 16 client tools.");
    }
    const names = new Set();
    return declarations.map((tool) => {
        if (!record(tool) || Object.keys(tool).some((key) => !declarationFields.has(key))) {
            throw new Error("A declaration takes name, description, inputSchema, and outputSchema.");
        }
        const { name, description, inputSchema, outputSchema } = tool;
        if (typeof name !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(name) ||
            /^(eve__|teve__|schedule__)/.test(name) || forbiddenKeys.has(name) || reservedNames.has(name) || names.has(name)) {
            throw new Error("Client tool names must be unique, use 1 to 64 letters, digits, underscores, or hyphens, and avoid reserved names.");
        }
        if (typeof description !== "string" || !description.trim())
            throw new Error(`Client tool "${name}" needs a description.`);
        names.add(name);
        return {
            name, description,
            inputSchema: clientSchema(inputSchema, `${name} inputSchema`),
            outputSchema: clientSchema(outputSchema, `${name} outputSchema`),
        };
    });
}
