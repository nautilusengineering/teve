const built = new WeakMap();
export function namedScopeCollectionName(definitionName, scopeName, scope) {
    return (typeof scope === "function" ? undefined : scope.id) ?? `${definitionName}/${scopeName}`;
}
export function namedScopeDefinition(definition, scopeName) {
    const entry = definition.scopes !== undefined && Object.hasOwn(definition.scopes, scopeName)
        ? definition.scopes[scopeName]
        : undefined;
    if (entry === undefined)
        throw new Error(`Dynamic schedules definition has no scope "${scopeName}". Its scopes are: ${Object.keys(definition.scopes ?? {}).join(", ") || "none"}.`);
    let scopes = built.get(definition);
    if (scopes === undefined) {
        scopes = new Map();
        built.set(definition, scopes);
    }
    const existing = scopes.get(scopeName);
    if (existing !== undefined)
        return existing;
    const scope = typeof entry === "function" ? { resolve: entry } : entry;
    const { scopes: _scopes, id: _id, ...shared } = definition;
    const preparePayload = scope.preparePayload ?? shared.preparePayload;
    const scoped = {
        ...shared,
        ...(scope.run !== undefined && { run: scope.run }),
        ...(scope.approval !== undefined && { approval: { ...shared.approval, ...scope.approval } }),
        ...(preparePayload !== undefined && {
            preparePayload: (payload, context) => preparePayload(payload, { ...context, scopeName }),
        }),
        scope: (context) => scope.resolve({ ...context, scopeName }),
    };
    scopes.set(scopeName, scoped);
    return scoped;
}
