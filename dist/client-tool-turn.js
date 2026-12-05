export function withClientTools(manifest, declarations, catalog) {
    if (declarations === undefined)
        return manifest;
    const taken = new Set([...manifest.tools.map(({ name }) => name), ...catalog?.deferred ?? []]);
    const tools = declarations.map(({ name, description, inputSchema, outputSchema }) => {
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
