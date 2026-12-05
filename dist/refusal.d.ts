import type { LanguageModelMiddleware } from "ai";
export declare const MODEL_REFUSED = "The model refused to answer. What it refused stays in the conversation, so if it refuses again, start the conversation over.";
export declare function refusalMiddleware(): LanguageModelMiddleware;
