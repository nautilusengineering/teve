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
export declare function defineJsonSchema<T = unknown>(schema: object, check?: (value: T) => string | undefined): ToolSchema<T>;
export declare function prepareJsonSchema<T = unknown>(schema: object, prepare: (value: unknown) => unknown): ToolSchema<T>;
export interface ToolContext {
    getSandbox(): Promise<SandboxSession>;
    readonly abortSignal: AbortSignal;
    readonly session: {
        readonly id: string;
    };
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
    readonly label?: {
        start?(input: INPUT): string;
    } | false;
}
export declare const defineTool: <INPUT, OUTPUT>(definition: ToolDefinition<INPUT, OUTPUT>) => ToolDefinition<INPUT, OUTPUT>;
export declare const frameworkTool: <T extends object>(definition: T) => T;
export declare const interactionOnly: <T>(execute: T) => T;
export declare const promotesToTask: <T>(execute: T) => T;
export interface WorkflowToolContext {
    readonly abortSignal?: AbortSignal;
    ask(question: ToolQuestion, options?: ToolAskOptions): Promise<ToolAnswer>;
}
export type WorkflowExecuteToolDefinition<INPUT = unknown, OUTPUT = unknown> = ToolDefinition<INPUT, OUTPUT, WorkflowToolContext>;
export declare const defineWorkflowTool: <INPUT, OUTPUT>(definition: WorkflowExecuteToolDefinition<INPUT, OUTPUT>) => WorkflowExecuteToolDefinition<INPUT, OUTPUT>;
export declare function executeSleepTool(): Promise<never>;
export declare function toolLabel(verb: string, value: unknown): string;
export declare function serializeOutputSchema<T>(source: T): T extends null | undefined ? T : Record<string, unknown>;
export type ToolSchemaSource = ToolSchema<unknown> | Record<string, unknown> | (StandardSchemaV1 & StandardJSONSchemaV1);
export declare const toInputSchema: <T extends ToolSchemaSource>(source: T) => T;
export declare const serializeInputSchema: (source: ToolSchemaSource) => Record<string, unknown>;
/**
 * Copied from tools/schema.ts in vercel/eve@08034cde67d2.
 * Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
 */
export declare function followRefs(root: Record<string, unknown>, schema: unknown): Generator<Record<string, unknown>>;
export interface ApprovedCall {
    readonly responder: never;
}
