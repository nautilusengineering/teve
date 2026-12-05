import type { LanguageModelMiddleware } from "ai";
export declare const takesKeepWarm: (model: unknown) => boolean;
export declare function requestBodyMiddleware(): LanguageModelMiddleware;
