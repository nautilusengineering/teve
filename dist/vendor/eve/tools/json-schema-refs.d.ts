import { type JsonObject } from "../shared/json.js";
export declare function followRefs(root: JsonObject, schema: unknown): Generator<Record<string, unknown>>;
export declare function rebaseLocalJsonSchemaRefs(schema: JsonObject, prefix: string): JsonObject;
export declare function decodeJsonPointer(location: string): string[];
