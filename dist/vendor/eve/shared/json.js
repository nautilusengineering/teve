export function jsonValuesEqual(left, right) {
    if (left === right)
        return true;
    if (Array.isArray(left) || Array.isArray(right)) {
        return (Array.isArray(left) &&
            Array.isArray(right) &&
            left.length === right.length &&
            left.every((value, index) => jsonValuesEqual(value, right[index])));
    }
    if (left === null || right === null || typeof left !== "object" || typeof right !== "object") {
        return false;
    }
    const leftEntries = Object.entries(left);
    const rightRecord = right;
    return (leftEntries.length === Object.keys(rightRecord).length &&
        leftEntries.every(([key, value]) => Object.hasOwn(rightRecord, key) && jsonValuesEqual(value, rightRecord[key])));
}
const INVALID_JSON_VALUE_CANDIDATE = Symbol("invalid-json-value-candidate");
const JSON_VALUE_ERROR_MESSAGE = "Expected a JSON-serializable value.";
const JSON_OBJECT_ERROR_MESSAGE = "Expected a JSON-serializable object.";
export function parseJsonValue(value) {
    const normalized = normalizeJsonValueCandidate(value);
    if (normalized === INVALID_JSON_VALUE_CANDIDATE) {
        throw new TypeError(JSON_VALUE_ERROR_MESSAGE);
    }
    return normalized;
}
export function parseJsonObject(value) {
    const normalized = parseJsonValue(value);
    if (!isJsonObjectValue(normalized)) {
        throw new TypeError(JSON_OBJECT_ERROR_MESSAGE);
    }
    return normalized;
}
function normalizeJsonValueCandidate(value, seen = new WeakSet()) {
    if (value === null || typeof value === "boolean" || typeof value === "string") {
        return value;
    }
    if (typeof value === "number") {
        return Number.isFinite(value) ? value : INVALID_JSON_VALUE_CANDIDATE;
    }
    if (Array.isArray(value)) {
        const normalizedItems = [];
        for (const item of value) {
            const normalizedItem = normalizeJsonValueCandidate(item, seen);
            if (normalizedItem === INVALID_JSON_VALUE_CANDIDATE) {
                return INVALID_JSON_VALUE_CANDIDATE;
            }
            normalizedItems.push(normalizedItem);
        }
        return normalizedItems;
    }
    if (typeof value !== "object" || value === undefined) {
        return INVALID_JSON_VALUE_CANDIDATE;
    }
    if (!isPlainObject(value)) {
        return INVALID_JSON_VALUE_CANDIDATE;
    }
    if (seen.has(value)) {
        return INVALID_JSON_VALUE_CANDIDATE;
    }
    seen.add(value);
    const normalized = {};
    for (const [key, entry] of Object.entries(value)) {
        if (entry === undefined) {
            continue;
        }
        const normalizedEntry = normalizeJsonValueCandidate(entry, seen);
        if (normalizedEntry === INVALID_JSON_VALUE_CANDIDATE) {
            return INVALID_JSON_VALUE_CANDIDATE;
        }
        normalized[key] = normalizedEntry;
    }
    seen.delete(value);
    return normalized;
}
export function isJsonObjectValue(value) {
    return value !== null && !Array.isArray(value) && typeof value === "object";
}
function isPlainObject(value) {
    const prototype = Object.getPrototypeOf(value);
    return prototype === null || Object.getPrototypeOf(prototype) === null;
}
