// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/public/channels/a2a.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { declaredAuthChallenges, readOAuthResourceOptions } from "../../channel/auth/definitions.js";
import { sessionAuthFromResult } from "../../channel/auth/result.js";
import { agentCardResponse, buildAgentCard, } from "../../internal/a2a/agent-card.js";
import { A2aTaskExecution } from "../../internal/a2a/execution.js";
import { a2aRequestBodyMaxBytes, handleA2aJsonRpc } from "../../internal/a2a/json-rpc.js";
import { resolveInstalledPackageInfo } from "../../../../sandbox/shims/environment.js";
import { clientUrl, validateHttpEndpointRequest, validateHttpMetadataRequest, } from "../../internal/http/request-guards.js";
import { readRouteSessionCreator } from "../../../../channels/shims/channel.js";
import { routeAuth } from "./auth.js";
import { mergeUploadPolicy, } from "./upload-policy.js";
import { defineChannel, GET, OPTIONS, POST } from "../../../../channels/shims/channel.js";
/** Well-known discovery path (RFC 8615) for an A2A Agent Card. */
export const A2A_AGENT_CARD_PATH = "/.well-known/agent-card.json";
const DEFAULT_ROUTE = "/eve/v1/a2a";
const DEFAULT_MAX_BLOCKING_MS = 25_000;
/**
 * Publishes this agent as an A2A server: an Agent Card at `/.well-known/agent-card.json` and a
 * JSON-RPC endpoint at `route`. Each A2A context is one durable eve session bound to the
 * authenticated caller; each task is one turn of it.
 */
export function a2aChannel(input) {
    if (input?.auth === undefined) {
        throw new Error("a2aChannel requires auth. Use none() for explicit public access.");
    }
    const path = input.route ?? DEFAULT_ROUTE;
    if (!path.startsWith("/") || path === A2A_AGENT_CARD_PATH) {
        throw new Error(`a2aChannel route must be an absolute path other than ${A2A_AGENT_CARD_PATH}.`);
    }
    const maxBlockingMs = input.maxBlockingMs ?? DEFAULT_MAX_BLOCKING_MS;
    if (!Number.isFinite(maxBlockingMs) || maxBlockingMs <= 0) {
        throw new Error("a2aChannel maxBlockingMs must be a positive number of milliseconds.");
    }
    const publicOrigin = input.publicOrigin === undefined ? undefined : parsePublicOrigin(input.publicOrigin);
    const uploadPolicy = mergeUploadPolicy(input.uploadPolicy);
    const maxBodyBytes = a2aRequestBodyMaxBytes(uploadPolicy === "disabled" ? 0 : uploadPolicy.maxBytes);
    const security = {
        challenges: declaredAuthChallenges(input.auth),
        oauth: readOAuthResourceOptions(input.auth),
    };
    const card = async (request, args) => {
        const failure = validateHttpMetadataRequest(request, "A2A", input.plainHttp);
        if (failure !== undefined)
            return failure;
        const body = buildAgentCard({
            described: await args.describe(),
            endpointUrl: new URL(path, publicOrigin ?? clientUrl(request, input.plainHttp).origin).toString(),
            eveVersion: resolveInstalledPackageInfo().version,
            fileInputModes: fileInputModes(uploadPolicy),
            options: input.card,
            security,
        });
        return await agentCardResponse(request, body, {
            ...CARD_CORS,
            "access-control-expose-headers": "ETag, Last-Modified",
            "cache-control": "public, max-age=300",
        });
    };
    const rpc = async (request, args) => {
        const failure = validateHttpEndpointRequest(request, "A2A", input.plainHttp);
        if (failure !== undefined)
            return failure;
        const auth = await routeAuth(request, input.auth);
        if (auth instanceof Response)
            return auth;
        const createSession = readRouteSessionCreator(args);
        if (createSession === undefined) {
            return Response.json({ error: "A2A requires agent route context." }, { status: 500 });
        }
        const execution = new A2aTaskExecution({
            createSession,
            attachSession: args.attachSession,
            maxBlockingMs,
            resolveSession: args.resolveSession,
            toolActivity: input.toolActivity ?? true,
            ...(input.failureText !== undefined && { failureText: input.failureText }),
            uploadPolicy,
        });
        return await handleA2aJsonRpc(request, sessionAuthFromResult(auth), execution, maxBodyBytes);
    };
    return defineChannel({
        routes: [
            GET(A2A_AGENT_CARD_PATH, card),
            OPTIONS(A2A_AGENT_CARD_PATH, async (request) => {
                const failure = validateHttpMetadataRequest(request, "A2A", input.plainHttp);
                return failure ?? new Response(null, { headers: CARD_CORS, status: 204 });
            }),
            POST(path, rpc),
        ],
        uploadPolicy: input.uploadPolicy,
    });
}
const CARD_CORS = {
    "access-control-allow-methods": "GET, OPTIONS",
    "access-control-allow-origin": "*",
};
function parsePublicOrigin(origin) {
    let parsed;
    try {
        parsed = new URL(origin);
    }
    catch {
        throw new Error(`a2aChannel publicOrigin must be an absolute URL. Received: ${origin}`);
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new Error(`a2aChannel publicOrigin must be an http(s) origin. Received: ${origin}`);
    }
    if (parsed.pathname !== "/" ||
        parsed.search !== "" ||
        parsed.hash !== "" ||
        parsed.username !== "" ||
        parsed.password !== "") {
        throw new Error(`a2aChannel publicOrigin must be an origin with no path, query, or credentials; set route for the path. Received: ${origin}`);
    }
    return parsed.origin;
}
function fileInputModes(policy) {
    if (policy === "disabled" || policy.maxBytes === 0)
        return [];
    return policy.allowedMediaTypes === "*" ? ["*/*"] : policy.allowedMediaTypes;
}
