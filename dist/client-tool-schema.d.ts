import type { JSONValue } from "ai";
import { type JsonSchema } from "./json-schema.js";
export declare const CLIENT_TOOL_BYTES: number;
export declare const CLIENT_TOOL_TURN_BYTES: number;
export declare function clientJson(value: unknown, label: string, limit?: number, result?: boolean): {
    value: JSONValue;
    bytes: number;
};
export declare function clientSchema(schema: unknown, label: string): JsonSchema;
export declare function authoredClientSchema(schema: unknown, label: string): JsonSchema;
export declare function clientToolValue(schema: JsonSchema, input: unknown, label: string, result?: boolean): {
    value: JSONValue;
    bytes: number;
};
export interface ClientToolDeclaration {
    name: string;
    description: string;
    inputSchema: JsonSchema;
    outputSchema: JsonSchema;
}
export declare function clientToolDeclarations(input: unknown): ClientToolDeclaration[];
