export type JsonSchema = Record<string, unknown>;
export declare function schemaProblem(schema: JsonSchema, value: unknown, at: string, strict?: boolean): string | undefined;
export declare const invalidInput: (problem: string) => Error;
