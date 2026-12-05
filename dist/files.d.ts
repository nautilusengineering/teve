import type { LanguageModelMiddleware } from "ai";
import type { AgentRegistry } from "./loader.js";
export { channelFileUrl } from "./file-ref.js";
export declare function fileMiddleware(registry: AgentRegistry): LanguageModelMiddleware;
