import type { Approval } from "../../approval/definition.js";
import type { SandboxSession } from "../../vendor/eve/shared/sandbox-session.js";
import type { ToolModelOutput } from "../../vendor/eve/tools/model-output.js";
export { toolOutput, toolOutputPart } from "../../vendor/eve/tools/model-output.js";
export type { ToolModelOutput, ToolModelOutputPart } from "../../vendor/eve/tools/model-output.js";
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
    toModelOutput?(output: OUTPUT): ToolModelOutput | Promise<ToolModelOutput>;
    readonly label?: {
        start?(input: INPUT): string;
    } | false;
}
export declare const defineTool: <INPUT, OUTPUT>(definition: ToolDefinition<INPUT, OUTPUT>) => ToolDefinition<INPUT, OUTPUT>;
export declare const frameworkTool: <T extends object>(definition: T) => T;
export declare const interactionOnly: <T>(execute: T) => T;
export interface ToolQuestionOption {
    readonly id: string;
    readonly label: string;
    readonly description?: string;
    readonly style?: "primary" | "danger" | "default";
}
export interface ToolQuestion {
    readonly prompt: string;
    readonly title?: string;
    readonly display?: "confirmation" | "select" | "text";
    readonly allowFreeform?: boolean;
    readonly options?: readonly ToolQuestionOption[];
    readonly initialOptionId?: string;
}
export interface ToolAskOptions {
    readonly signal?: AbortSignal;
}
export type ToolAnswer = {
    readonly status: "answered";
    readonly optionId?: string;
    readonly text?: string;
} | {
    readonly status: "cancelled";
} | {
    readonly status: "unavailable";
};
export interface WorkflowToolContext {
    readonly abortSignal?: AbortSignal;
    ask(question: ToolQuestion, options?: ToolAskOptions): Promise<ToolAnswer>;
}
export type WorkflowExecuteToolDefinition<INPUT = unknown, OUTPUT = unknown> = ToolDefinition<INPUT, OUTPUT, WorkflowToolContext>;
export declare const defineWorkflowTool: <INPUT, OUTPUT>(definition: WorkflowExecuteToolDefinition<INPUT, OUTPUT>) => WorkflowExecuteToolDefinition<INPUT, OUTPUT>;
export declare function executeSleepTool(): Promise<never>;
export declare function toolLabel(verb: string, value: unknown): string;
export declare function serializeOutputSchema<T>(source: T): T extends null | undefined ? T : Record<string, unknown>;
export type ToolSchemaSource = ToolSchema<unknown> | Record<string, unknown>;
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
