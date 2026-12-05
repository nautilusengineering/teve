import type { HarnessToolDefinition } from "../../../../connections/shims/eve.js";
import type { ResolvedConnectionDefinition } from "../../../../connections/shims/eve.js";
import type { ConnectionToolMetadata } from "../../shared/connection-types.js";
export declare function entrySignature(definition: HarnessToolDefinition, inputSchema?: Record<string, unknown>): string;
export declare function connectionToolSignature(connection: ResolvedConnectionDefinition, tool: ConnectionToolMetadata): string;
export declare function programOutputNote(definition: HarnessToolDefinition): string | undefined;
