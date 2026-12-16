// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/shared/connection-ownership.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export function connectionToolName(connectionName, toolName) {
    return `${connectionName}__${toolName}`;
}
function owningConnection(name, connectionNames) {
    for (const connection of connectionNames) {
        if (name === connection || name.startsWith(connectionToolName(connection, ""))) {
            return connection;
        }
    }
    return undefined;
}
export function assertNotConnectionOwned(input) {
    const connection = owningConnection(input.name, input.connectionNames);
    if (connection === undefined)
        return;
    const conflict = input.name === connection
        ? `has the same name as connection "${connection}"`
        : `starts with "${connection}__", which belongs to connection "${connection}"`;
    throw new Error(`${input.subject} "${input.name}" ${conflict}. ${input.remedy}`);
}
export function assertSubscriptionSourceNamesDistinct(input) {
    const shared = input.connectionNames.filter((name) => input.channelNames.has(name));
    if (shared.length > 0)
        throw new Error(`A channel and a connection are both named ${shared.map((name) => `"${name}"`).join(", ")} and both offer subscriptions, so a subscription's source name would be ambiguous. Rename one.`);
}
export function assertStaticConnectionOwnership(input) {
    const { connectionNames } = input;
    const checks = [
        ["Connection", connectionNames, "Rename one of the connections."],
        ["Tool", input.toolNames, "Rename the tool file."],
        ["Subagent", input.subagentNames, "Rename the subagent directory."],
    ];
    for (const [subject, names, remedy] of checks) {
        for (const name of names) {
            const owners = names === connectionNames
                ? connectionNames.filter((other) => other !== name)
                : connectionNames;
            assertNotConnectionOwned({ connectionNames: owners, name, remedy, subject });
        }
    }
}
