import type { JsonObject, JsonValue } from "../protocol/session-events/json.js";
export type { JsonArray, JsonObject, JsonPrimitive, JsonValue, } from "../protocol/session-events/json.js";
export declare function parseJsonValue(value: unknown): JsonValue;
export declare function parseJsonObject(value: unknown): JsonObject;
export declare function isJsonObjectValue(value: JsonValue | undefined): value is JsonObject;
