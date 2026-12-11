import type { JSONValue } from "ai";
import type { StepPreparation } from "./define.js";
import type { DynamicMemoBank, ToolManifest } from "./types.js";
export declare class DynamicDefinitionError extends Error {
}
export declare class MissingOfferingMemoError extends Error {
}
export declare function checkDynamicDefinition<T>(optedIn: boolean | undefined, check: () => T): T;
export declare const digest: (text: string) => string;
export declare function assertJsonBudget(value: unknown, limit: number, label: string): void;
export declare function plainJson(value: unknown, label: string): JSONValue;
export declare function dynamicMemos(sessionId: string, revision: string, prior: DynamicMemoBank | undefined | (() => Promise<DynamicMemoBank | undefined>), abortSignal: AbortSignal, restoring?: boolean): {
    memo(file: string): <T>(key: unknown, run: (info: {
        abortSignal: AbortSignal;
        idempotencyKey: string;
    }) => T | Promise<T>) => Promise<T>;
    finish(): DynamicMemoBank;
    forSource(file: string): Record<string, JSONValue>;
    close(): void;
};
export declare function offeringVersion(declaration: Omit<ToolManifest, "offering">, source: string, memos: unknown, sourceDigest: string | undefined, skills?: readonly {
    name: string;
    description: string;
    content: string;
}[], executable?: {
    bundleDigest?: string;
    policyDigest?: string;
}, deferred?: unknown): string;
export declare function readStepPreparation(value: StepPreparation | void, tools: readonly string[], replyTool?: string): StepPreparation | undefined;
