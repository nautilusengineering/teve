// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/execution/catalog/search.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { isConnectionAuthorizationRequiredError } from "../../connections/errors.js";
import { connectionToolName } from "../../shared/connection-ownership.js";
import { CALL_TOOL_NAME, SEARCH_TOOL_NAME, SKILL_TOOL_NAME } from "../../../../connections/catalog-tools.js";
import { SUBSCRIBE_TOOL } from "../../../../connections/shims/eve.js";
import { readEventCatalog } from "../../../../connections/shims/eve.js";
import { serializeInputSchema, toInputSchema } from "../../../../sandbox/shims/tools.js";
import { toErrorMessage } from "../../shared/errors.js";
import { renderToolSignature } from "../../tools/signature.js";
import { authorizationRequired, completeConnectionSignIn, listConnectionTools, listingFailureMessage, ListingTimeoutError, withListingDeadline, } from "./connection-auth.js";
import { connectionSignInEntry } from "../../../../connections/shims/eve.js";
import { closestNames, isEmptyQuery, rankCandidates } from "./rank.js";
import { connectionToolSignature, entrySignature } from "./signatures.js";
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;
function searchDescription({ connections, skills, subscriptions, tools }) {
    return [
        "Search your own catalog for tools, agents, skills, and connected services that aren't in your tool list. Use it when nothing in your tool list fits the request; it doesn't search the web.",
        tools
            ? `A result with \`tool\` has the exact name, description, and TypeScript signature: call it with ${CALL_TOOL_NAME}({ name, input }).`
            : undefined,
        skills
            ? `A result with \`skill\` has the name and description: load it with ${SKILL_TOOL_NAME}({ name }).`
            : undefined,
        subscriptions
            ? `A result with \`event\` is an event you can subscribe to: it has the \`source\`, the exact event name, and the signature of the ${SUBSCRIBE_TOOL} call. Find them with the prefix "subscriptions__<source>__" or with words such as "github check suite".`
            : undefined,
        "`searched` counts the entries the query covered, and `remaining` counts the matches past `limit`: when `remaining` is 0, nothing else the query covered matched. Connections under `unavailable` weren't searched.",
        'When you already know a name or connection, from the catalog listing, an earlier result, or an error, search it directly: the exact name, or "<connection>__", which is faster and returns only that connection\'s tools.',
        connections
            ? `A connection that needs sign-in appears as a tool named after the connection: calling it with ${CALL_TOOL_NAME}({ name }) asks the user to sign in. \`searched\` counts its tools only after sign-in.`
            : undefined,
    ]
        .filter((sentence) => sentence !== undefined)
        .join(" ");
}
const SEARCH_INPUT_SCHEMA = toInputSchema({
    type: "object",
    properties: {
        query: {
            type: "string",
            minLength: 1,
            description: "Words describing the capability, such as 'list open issues'; an exact name; or a namespace prefix such as 'linear__', which searches only that connection's tools.",
        },
        limit: {
            type: "integer",
            minimum: 1,
            maximum: MAX_LIMIT,
            description: `Maximum results, best matches first. Defaults to ${DEFAULT_LIMIT}.`,
        },
    },
    required: ["query"],
    additionalProperties: false,
});
const SEARCH_LABEL = {
    start: (input) => `Search tools${labelQuery(input)}`,
    complete: (input, output) => {
        const { results, unavailable = [] } = output;
        const searched = `Searched tools${labelQuery(input)}, found ${results.length === 0 ? "nothing" : String(results.length)}`;
        if (results.length > 0 || unavailable.length === 0)
            return searched;
        const connections = unavailable.length === 1 ? "connection" : "connections";
        return `${searched}; ${String(unavailable.length)} ${connections} unavailable`;
    },
};
function labelQuery(input) {
    const query = input.query?.trim();
    return query ? ` for “${query}”` : "";
}
export function createSearchTool(input) {
    return {
        description: searchDescription(input.reach),
        execute: (rawInput, options) => search(input, rawInput, options?.ctx),
        frameworkTool: true,
        inputSchema: SEARCH_INPUT_SCHEMA,
        label: SEARCH_LABEL,
        name: SEARCH_TOOL_NAME,
    };
}
async function search(catalog, input, ctx) {
    const query = input.query ?? "";
    if (isEmptyQuery(query)) {
        throw new Error(`${SEARCH_TOOL_NAME} needs at least one word in query, such as a capability ("list open issues") or a name or connection prefix ("linear__").`);
    }
    const namespace = parseNamespace(query);
    const inScope = (name) => namespace === undefined || inNamespace(name, namespace);
    const channels = await Promise.all(catalog.subscriptions.channels
        .filter(({ channelName }) => namespace === undefined || mayOwnNamespace(subscriptionName(channelName), namespace))
        .map(searchChannelEvents));
    const candidates = [
        ...catalog.deferred.map((definition) => entryCandidate(definition, catalog.describe)),
        ...catalog.skills.map(skillCandidate),
        ...channels.flatMap((channel) => ("candidates" in channel ? channel.candidates : [])),
    ].filter((candidate) => inScope(candidate.fullName));
    const unavailable = [];
    const reportUnavailable = (entry) => {
        if (!unavailable.some(({ connection }) => connection === entry.connection))
            unavailable.push(entry);
    };
    for (const channel of channels)
        if ("unavailable" in channel)
            reportUnavailable(channel.unavailable);
    const { registry } = catalog;
    const allowedConnections = new Set(catalog.connections.map(({ connectionName }) => connectionName));
    const visibleConnections = registry === undefined
        ? []
        : registry
            .getConnections()
            .filter(({ connectionName }) => allowedConnections.has(connectionName));
    if (registry !== undefined) {
        const connections = visibleConnections.filter(({ connectionName }) => namespace === undefined || mayOwnNamespace(connectionName, namespace));
        const found = await Promise.all(connections.map((connection) => searchConnection(registry, connection, ctx)));
        for (const connection of found) {
            if ("unavailable" in connection)
                reportUnavailable(connection.unavailable);
            else
                candidates.push(...connection.candidates.filter((candidate) => inScope(candidate.fullName)));
        }
    }
    if (registry !== undefined) {
        const sources = catalog.subscriptions.connections.filter(({ connectionName }) => namespace === undefined || mayOwnNamespace(subscriptionName(connectionName), namespace));
        const found = await Promise.all(sources.map((connection) => searchConnectionEvents(registry, connection, ctx)));
        for (const connection of found) {
            if ("unavailable" in connection) {
                reportUnavailable(connection.unavailable);
            }
            else {
                const known = new Set(candidates.map(({ fullName }) => fullName));
                candidates.push(...connection.candidates.filter((candidate) => !known.has(candidate.fullName) &&
                    (connection.signIn === candidate || inScope(candidate.fullName))));
            }
        }
    }
    if (namespace !== undefined && candidates.length === 0 && unavailable.length === 0) {
        throw new Error(unknownNamespaceMessage(namespace, visibleConnections, catalog.subscriptions));
    }
    const limit = clampInteger(input.limit, 1, MAX_LIMIT, DEFAULT_LIMIT);
    const matches = rankCandidates(query, candidates);
    const results = matches.slice(0, limit).map((candidate) => candidate.result());
    const found = {
        results,
        remaining: matches.length - results.length,
        searched: candidates.length,
    };
    return unavailable.length > 0 ? { ...found, unavailable } : found;
}
function parseNamespace(query) {
    const word = (query.trim().split(/\s+/u)[0] ?? "").replace(/^[^A-Za-z0-9_-]+/u, "");
    const namespace = word.slice(0, Math.max(0, word.lastIndexOf("__"))).replace(/_+$/u, "");
    return namespace === "" ? undefined : namespace;
}
function inNamespace(name, namespace) {
    return name === namespace || name.startsWith(`${namespace}__`);
}
function mayOwnNamespace(connectionName, namespace) {
    return inNamespace(connectionName, namespace) || namespace.startsWith(`${connectionName}__`);
}
function unknownNamespaceMessage(namespace, connections, subscriptions) {
    if (connections.some(({ connectionName }) => connectionName === namespace)) {
        return `Connection "${namespace}" has no tools.`;
    }
    const sources = [
        ...subscriptions.channels.map(({ channelName }) => ({ description: "", name: channelName })),
        ...subscriptions.connections.map(({ connectionName, description }) => ({
            description,
            name: connectionName,
        })),
    ].map(({ description, name }) => ({ description, name: subscriptionName(name) }));
    if (sources.some(({ name }) => name === namespace)) {
        return `Subscription source "${namespace.slice(SUBSCRIPTION_PREFIX.length)}" has no events.`;
    }
    const closestConnections = closestNames(namespace, connections.map(({ connectionName, description }) => ({
        description,
        name: connectionName,
    })));
    const closestSources = closestNames(namespace, sources);
    const closest = [
        ...(closestConnections.length > 0
            ? [`Closest connections: ${closestConnections.join(", ")}.`]
            : []),
        ...(closestSources.length > 0
            ? [`Closest subscription sources: ${closestSources.join(", ")}.`]
            : []),
    ];
    const hint = closest.length > 0
        ? closest.join(" ")
        : `Find names in the catalog listing or your tool list, or call ${SEARCH_TOOL_NAME} with plain words.`;
    return `No entries are named "${namespace}__…". ${hint}`;
}
async function searchConnection(registry, connection, ctx) {
    const name = connection.connectionName;
    let listing;
    try {
        listing = await listConnectionTools(connection, await completeConnectionSignIn(registry, connection, ctx));
    }
    catch (error) {
        return { unavailable: { connection: name, error: listingFailureMessage(name, error) } };
    }
    if ("failure" in listing)
        return { unavailable: { connection: name, error: listing.failure } };
    if ("authorization" in listing)
        return { candidates: [signInCandidate(registry, connection)] };
    return { candidates: listing.tools.map((tool) => toolCandidate(connection, tool)) };
}
async function searchChannelEvents({ channelName, catalog, }) {
    try {
        return {
            candidates: (await withListingDeadline(channelName, "events", () => readEventCatalog(catalog))).map((event) => subscriptionCandidate(channelName, "channel", event)),
        };
    }
    catch (error) {
        return {
            unavailable: {
                connection: channelName,
                error: error instanceof ListingTimeoutError
                    ? error.message
                    : `Failed to list the events of channel "${channelName}": ${toErrorMessage(error)}`,
            },
        };
    }
}
async function searchConnectionEvents(registry, connection, ctx) {
    const name = connection.connectionName;
    let session;
    try {
        session = await completeConnectionSignIn(registry, connection, ctx);
        const eventActions = registry.getClient(name).eventActions;
        const events = eventActions === undefined
            ? []
            : await withListingDeadline(name, "events", () => eventActions.getEvents(), connection.listingTimeoutMs);
        return {
            candidates: events.map((event) => subscriptionCandidate(name, "connection", event)),
        };
    }
    catch (error) {
        if (session !== undefined && isConnectionAuthorizationRequiredError(error)) {
            const required = authorizationRequired(name, session, error);
            if ("failure" in required)
                return { unavailable: { connection: name, error: required.failure } };
            const signIn = signInCandidate(registry, connection);
            return { candidates: [signIn], signIn };
        }
        return { unavailable: { connection: name, error: listingFailureMessage(name, error) } };
    }
}
const SUBSCRIPTION_PREFIX = "subscriptions__";
function subscriptionName(source) {
    return `${SUBSCRIPTION_PREFIX}${source}`;
}
function subscriptionCandidate(source, kind, event) {
    const description = event.description === "" ? `A ${kind} event of ${source}.` : event.description;
    const inputSchema = serializeInputSchema(event.inputSchema);
    return {
        connection: { description: `Events from the ${source} ${kind}.`, name: source },
        description,
        inputSchema,
        name: event.name,
        result: () => ({
            description,
            event: event.name,
            signature: renderToolSignature({
                name: SUBSCRIBE_TOOL,
                inputSchema: {
                    type: "object",
                    additionalProperties: false,
                    required: ["source", "event", "input", "ttlMs"],
                    properties: {
                        source: { const: source },
                        event: { const: event.name },
                        input: inputSchema,
                        ttlMs: { type: ["integer", "null"] },
                    },
                },
            }),
            source,
        }),
        fullName: `${subscriptionName(source)}__${event.name}`,
    };
}
function entryCandidate(definition, describe) {
    const inputSchema = serializeInputSchema(definition.inputSchema);
    const description = describe(definition);
    return {
        description,
        inputSchema,
        name: definition.name,
        result: () => ({
            description,
            signature: entrySignature(definition, inputSchema),
            tool: definition.name,
        }),
        fullName: definition.name,
    };
}
function skillCandidate({ description, name, path }) {
    return {
        description,
        fullName: name,
        name,
        result: () => ({ description, path, skill: name }),
    };
}
function toolCandidate(connection, tool) {
    const name = connectionToolName(connection.connectionName, tool.name);
    return {
        connection: { description: connection.description, name: connection.connectionName },
        description: tool.description,
        inputSchema: tool.inputSchema,
        name: tool.name,
        result: () => ({
            description: tool.description,
            signature: connectionToolSignature(connection, tool),
            tool: name,
        }),
        fullName: name,
    };
}
function signInCandidate(registry, connection) {
    const entry = connectionSignInEntry(registry, connection);
    return {
        description: connection.description,
        name: connection.connectionName,
        result: () => ({
            description: entry.description,
            signature: entrySignature(entry),
            tool: entry.name,
        }),
        fullName: entry.name,
    };
}
function clampInteger(value, min, max, fallback) {
    if (typeof value !== "number" || !Number.isFinite(value))
        return fallback;
    return Math.min(max, Math.max(min, Math.trunc(value)));
}
