import { AsyncLocalStorage } from "node:async_hooks";
import { type LanguageModelMiddleware } from "ai";
import type { ModelRetryState } from "../model-retry.js";
type Generate = Parameters<NonNullable<LanguageModelMiddleware["wrapGenerate"]>>[0];
type ModelParams = Generate["params"];
export declare const providerAttempt: AsyncLocalStorage<{
    state: ModelRetryState;
    initial: ModelRetryState["adjustment"];
    request?: ModelParams;
}>;
export type ProviderRejection = "image" | "search" | number;
export declare function providerRejection(error: unknown): ProviderRejection | undefined;
export declare function withoutImages(params: ModelParams): ModelParams | undefined;
export declare function providerToolMiddleware(): LanguageModelMiddleware;
export {};
