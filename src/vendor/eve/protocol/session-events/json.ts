// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/protocol/session-events/json.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
/**
 * JSON-serializable primitive values that can safely cross workflow and step boundaries.
 */
export type JsonPrimitive = boolean | number | string | null;

/**
 * JSON-serializable array values that can safely cross workflow and step boundaries.
 */
export type JsonArray = readonly JsonValue[];

/**
 * JSON-serializable object values that can safely cross workflow and step boundaries.
 */
export interface JsonObject {
  readonly [key: string]: JsonValue;
}

/**
 * JSON-serializable values that can safely cross workflow and step boundaries.
 */
export type JsonValue = JsonArray | JsonObject | JsonPrimitive;

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
