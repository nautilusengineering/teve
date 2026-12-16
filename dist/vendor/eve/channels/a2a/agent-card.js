import { A2A_PROTOCOL_VERSION } from "./protocol.js";
const OUTPUT_MODES = ["text/markdown", "text/plain", "application/json"];
export function buildAgentCard(input) {
    const { described, options } = input;
    const description = options?.description ?? described.description ?? `The ${described.name} eve agent.`;
    const skills = options?.skills ??
        (described.skills.length > 0
            ? described.skills.map((skill) => ({
                description: skill.description,
                id: skill.name,
                name: skill.name,
                tags: [],
            }))
            : [{ description, id: "default", name: described.name, tags: [] }]);
    const card = {
        capabilities: {
            extendedAgentCard: false,
            pushNotifications: false,
            streaming: true,
        },
        defaultInputModes: ["text/plain", "application/json", ...input.fileInputModes],
        defaultOutputModes: OUTPUT_MODES,
        description,
        name: options?.name ?? described.name,
        skills,
        supportedInterfaces: [
            {
                protocolBinding: "JSONRPC",
                protocolVersion: A2A_PROTOCOL_VERSION,
                url: input.endpointUrl,
            },
        ],
        version: options?.version ?? input.eveVersion,
        documentationUrl: options?.documentationUrl,
        iconUrl: options?.iconUrl,
        provider: options?.provider,
        ...securityFields(input),
    };
    return JSON.parse(JSON.stringify(card));
}
function securityFields(input) {
    const { options, security } = input;
    if (options?.securitySchemes !== undefined) {
        return {
            securitySchemes: options.securitySchemes,
            ...(options.securityRequirements !== undefined && {
                securityRequirements: options.securityRequirements,
            }),
        };
    }
    const schemes = new Set(security.challenges.map((challenge) => challenge.scheme));
    if (schemes.size === 0)
        return {};
    const issuer = security.oauth?.issuer ?? security.oauth?.authorizationServers?.[0];
    const securitySchemes = {};
    const securityRequirements = [];
    for (const scheme of schemes) {
        const name = scheme.toLowerCase();
        const http = { scheme };
        if (scheme === "Bearer" && issuer !== undefined) {
            http.description = `An OAuth 2.0 access token from ${issuer}.`;
        }
        securitySchemes[name] = { httpAuthSecurityScheme: http };
        const scopes = scheme === "Bearer" ? [...(security.oauth?.scopes ?? [])] : [];
        securityRequirements.push({ schemes: { [name]: { list: scopes } } });
    }
    return { securityRequirements, securitySchemes };
}
const CARD_LOADED_AT = new Date(Math.floor(Date.now() / 1000) * 1000);
export async function agentCardResponse(request, card, headers) {
    const body = JSON.stringify(card);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
    const etag = `"${Buffer.from(digest).toString("base64url").slice(0, 27)}"`;
    const validators = {
        ...headers,
        etag,
        "last-modified": CARD_LOADED_AT.toUTCString(),
    };
    if (isNotModified(request, etag))
        return new Response(null, { headers: validators, status: 304 });
    return new Response(body, {
        headers: { ...validators, "content-type": "application/json" },
    });
}
function isNotModified(request, etag) {
    const ifNoneMatch = request.headers.get("if-none-match");
    if (ifNoneMatch !== null) {
        return ifNoneMatch
            .split(",")
            .map((tag) => tag.trim().replace(/^W\//u, ""))
            .some((tag) => tag === "*" || tag === etag);
    }
    const ifModifiedSince = Date.parse(request.headers.get("if-modified-since") ?? "");
    return !Number.isNaN(ifModifiedSince) && CARD_LOADED_AT.getTime() <= ifModifiedSince;
}
