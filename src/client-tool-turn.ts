import type { ClientToolDeclaration } from "./client-tool-schema.js";
import type { AgentManifest, ToolManifest } from "./types.js";

export function withClientTools(
  manifest: AgentManifest,
  declarations: readonly ClientToolDeclaration[] | undefined,
  catalog: AgentManifest["clientToolCatalog"],
): AgentManifest {
  if (declarations === undefined) return manifest;
  const taken = new Set([...manifest.tools.map(({ name }) => name), ...catalog?.deferred ?? []]);
  const tools = declarations.map(({ name, description, inputSchema, outputSchema }): ToolManifest => {
    if (taken.has(name) || catalog?.connectionPrefixes.some((prefix) => name.startsWith(prefix))) {
      throw new Error(`Client tool "${name}" collides with the agent's tool catalog.`);
    }
    return {
      name, description, inputSchema, clientOutputSchema: outputSchema, clientToolFromMessage: true,
      timeout: "15 minutes", retries: 0, outputMode: "views-v1",
    };
  });
  return { ...manifest, tools: [...manifest.tools, ...tools] };
}
