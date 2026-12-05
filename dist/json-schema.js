export function schemaProblem(schema, value, at, strict = false) {
    if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
        return `${at} must be one of ${schema.enum.map((option) => JSON.stringify(option)).join(", ")}`;
    }
    switch (schema.type) {
        case "object": {
            if (typeof value !== "object" || value === null || Array.isArray(value))
                return `${at} must be an object`;
            const properties = (schema.properties ?? {});
            for (const key of (schema.required ?? [])) {
                if (!Object.hasOwn(value, key))
                    return `${at}.${key} is required`;
            }
            for (const [key, entry] of Object.entries(value)) {
                const property = !strict || Object.hasOwn(properties, key) ? properties[key] : undefined;
                if (property === undefined) {
                    if (schema.additionalProperties === false)
                        return `${at}.${key} is not a known field`;
                    continue;
                }
                const problem = schemaProblem(property, entry, `${at}.${key}`, strict);
                if (problem !== undefined)
                    return problem;
            }
            return undefined;
        }
        case "array": {
            if (!Array.isArray(value))
                return `${at} must be an array`;
            if (typeof schema.minItems === "number" && value.length < schema.minItems) {
                return `${at} must have at least ${schema.minItems} items`;
            }
            if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
                return `${at} must have at most ${schema.maxItems} items`;
            }
            const items = schema.items;
            if (items === undefined)
                return undefined;
            for (const [index, entry] of value.entries()) {
                const problem = schemaProblem(items, entry, `${at}[${index}]`, strict);
                if (problem !== undefined)
                    return problem;
            }
            return undefined;
        }
        case "null":
            return !strict || value === null ? undefined : `${at} must be null`;
        case "string": {
            if (typeof value !== "string")
                return `${at} must be a string`;
            const length = strict ? [...value].length : value.length;
            if (typeof schema.minLength === "number" && length < schema.minLength) {
                return schema.minLength === 1 ? `${at} must not be empty` : `${at} must have at least ${schema.minLength} characters`;
            }
            if (typeof schema.maxLength === "number" && length > schema.maxLength) {
                return `${at} must have at most ${schema.maxLength} characters`;
            }
            return undefined;
        }
        case "boolean":
            return typeof value === "boolean" ? undefined : `${at} must be a boolean`;
        case "number":
        case "integer": {
            if (typeof value !== "number" || (schema.type === "integer" && !Number.isInteger(value))) {
                return `${at} must be ${schema.type === "integer" ? "an integer" : "a number"}`;
            }
            if (typeof schema.minimum === "number" && value < schema.minimum)
                return `${at} must be at least ${schema.minimum}`;
            if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) {
                return `${at} must be greater than ${schema.exclusiveMinimum}`;
            }
            if (typeof schema.maximum === "number" && value > schema.maximum)
                return `${at} must be at most ${schema.maximum}`;
            return undefined;
        }
        default:
            return undefined;
    }
}
export const invalidInput = (problem) => new Error(`Invalid input: ${problem.replace(/\.$/, "")}.`);
