import type { ClientToolDeclaration } from "./client-tool-schema.js";
import type { AgentManifest } from "./types.js";
export declare function withClientTools(manifest: AgentManifest, declarations: readonly ClientToolDeclaration[] | undefined, catalog: AgentManifest["clientToolCatalog"]): AgentManifest;
