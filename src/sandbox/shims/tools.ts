import type { StandardJSONSchemaV1, StandardSchemaV1 } from "@standard-schema/spec";
import type { Approval } from "../../approval/definition.js";
import type { ToolAnswer, ToolAskOptions, ToolQuestion, ToolQuestionOption } from "../../define.js";
import type { SandboxSession } from "../../vendor/eve/shared/sandbox-session.js";

import type { ToolModelOutput, ToolModelOutputContext } from "../../vendor/eve/tools/model-output.js";
export { toolOutput, toolOutputPart } from "../../vendor/eve/tools/model-output-builders.js";
export type { ToolModelOutput, ToolModelOutputContext, ToolModelOutputPart } from "../../vendor/eve/tools/model-output.js";
export type { ToolAnswer, ToolAskOptions, ToolQuestion, ToolQuestionOption };

export interface ToolSchema<T> {
  readonly jsonSchema: Record<string, unknown>;
  readonly prepare?: (value: unknown) => unknown;
  readonly check?: (value: T) => string | undefined;
}

export function defineJsonSchema<T = unknown>(
  schema: object,
  check?: (value: T) => string | undefined
): ToolSchema<T> {
  return { jsonSchema: schema as Record<string, unknown>, check };
}

export function prepareJsonSchema<T = unknown>(schema: object, prepare: (value: unknown) => unknown): ToolSchema<T> {
  return { jsonSchema: schema as Record<string, unknown>, prepare };
}

export interface ToolContext {
  getSandbox(): Promise<SandboxSession>;
  readonly abortSignal: AbortSignal;
  readonly session: { readonly id: string };
}

export interface ToolDefinition<INPUT = unknown, OUTPUT = unknown, CONTEXT = ToolContext> {
  readonly description: string;
  readonly approval?: Approval<INPUT>;
  readonly inputSchema: ToolSchema<INPUT> | Record<string, unknown>;
  readonly outputSchema?: ToolSchema<OUTPUT>;
  execute(input: INPUT, ctx: CONTEXT): Promise<OUTPUT> | OUTPUT;
  readonly endsTurn?: boolean;
  readonly availableInSubagents?: boolean;
  toModelOutput?(output: OUTPUT, ctx: ToolModelOutputContext): ToolModelOutput | Promise<ToolModelOutput>;
  readonly label?: { start?(input: INPUT): string } | false;
}

export const defineTool = <INPUT, OUTPUT>(definition: ToolDefinition<INPUT, OUTPUT>): ToolDefinition<INPUT, OUTPUT> =>
  definition;

export const frameworkTool = <T extends object>(definition: T): T => definition;

export const interactionOnly = <T>(execute: T): T => execute;

export const promotesToTask = <T>(execute: T): T => execute;

export interface WorkflowToolContext {
  readonly abortSignal?: AbortSignal;
  ask(question: ToolQuestion, options?: ToolAskOptions): Promise<ToolAnswer>;
}

export type WorkflowExecuteToolDefinition<INPUT = unknown, OUTPUT = unknown> = ToolDefinition<
  INPUT,
  OUTPUT,
  WorkflowToolContext
>;

export const defineWorkflowTool = <INPUT, OUTPUT>(
  definition: WorkflowExecuteToolDefinition<INPUT, OUTPUT>
): WorkflowExecuteToolDefinition<INPUT, OUTPUT> => definition;

export async function executeSleepTool(): Promise<never> {
  throw new Error("teve runs sleep in the session workflow.");
}

export function toolLabel(verb: string, value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") return verb;
  const detail = String(value).trim();
  return detail === "" ? verb : `${verb} ${detail}`;
}

export function serializeOutputSchema<T>(source: T): T extends null | undefined ? T : Record<string, unknown> {
  if (source === null || source === undefined) return source as never;
  throw new Error("A teve session takes no output schema.");
}

export type ToolSchemaSource =
  | ToolSchema<unknown>
  | Record<string, unknown>
  | (StandardSchemaV1 & StandardJSONSchemaV1);

const isToolSchema = (source: ToolSchemaSource): source is ToolSchema<unknown> =>
  typeof (source as ToolSchema<unknown>).jsonSchema === "object" && (source as ToolSchema<unknown>).jsonSchema !== null;

const isStandardJsonSchema = (source: ToolSchemaSource): source is StandardSchemaV1 & StandardJSONSchemaV1 =>
  typeof (source as Partial<StandardJSONSchemaV1>)["~standard"]?.jsonSchema?.input === "function";

export const toInputSchema = <T extends ToolSchemaSource>(source: T): T => source;

export const serializeInputSchema = (source: ToolSchemaSource): Record<string, unknown> =>
  isToolSchema(source)
    ? source.jsonSchema
    : isStandardJsonSchema(source)
      ? source["~standard"].jsonSchema.input({ target: "draft-2020-12" })
      : source;

/**
 * Copied from tools/schema.ts in vercel/eve@08034cde67d2.
 * Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
 */
export function* followRefs(root: Record<string, unknown>, schema: unknown): Generator<Record<string, unknown>> {
  const seen = new Set<object>();
  let node = schema;
  while (typeof node === "object" && node !== null && !Array.isArray(node) && !seen.has(node)) {
    seen.add(node);
    yield node as Record<string, unknown>;
    node = resolveLocalRef(root, (node as Record<string, unknown>).$ref);
  }
}

function resolveLocalRef(root: Record<string, unknown>, ref: unknown): unknown {
  if (typeof ref !== "string" || (ref !== "#" && !ref.startsWith("#/"))) return undefined;
  let node: unknown = root;
  const segments = ref === "#" ? [] : ref.slice(2).split("/").map((segment) => decodeURIComponent(segment).replace(/~1/g, "/").replace(/~0/g, "~"));
  for (const segment of segments) {
    if (typeof node !== "object" || node === null || !Object.hasOwn(node, segment)) return undefined;
    node = (node as Record<string, unknown>)[segment];
  }
  return node;
}

export interface ApprovedCall {
  readonly responder: never;
}
