import type { LanguageModelMiddleware } from "ai";
import { type ToolArtifactStorage } from "./tool-artifacts.js";
export declare function toolMediaMiddleware(storage: ToolArtifactStorage | undefined): LanguageModelMiddleware;
