import { clientJson, clientToolDeclarations } from "./client-tool-schema.js";
import { createToolClaim } from "./shared.js";
import { Client } from "./vendor/eve/client/client.js";
import { createEveSessionRoutePath, EVE_SESSION_ROUTE_PATH } from "./vendor/eve/protocol/routes.js";
export { SessionStore } from "./vendor/eve/client/session-store.js";
export const TEVE_CREATE_OPERATION_PATH = `${EVE_SESSION_ROUTE_PATH}/operations`;
export const TEVE_CREATE_OPERATION_ID = "x-teve-operation-id";
export const TEVE_CREATE_OPERATION_SCOPE = "x-teve-operation-scope";
/** Make one secret for each interaction and retain it through retries. */
export { createToolClaim };
/** The client-tool routes use the same auth and header resolution as eve's HTTP client. */
export function createTeveHttpClient(options) {
    const client = options instanceof Client ? options : new Client(options);
    const request = async (path, body, signal) => {
        const response = await client.fetch(path, {
            signal,
            ...(body !== undefined && {
                method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" },
            }),
        });
        const data = await response.json().catch(() => undefined);
        signal?.throwIfAborted();
        if (!response.ok || data?.ok !== true) {
            throw Object.assign(new Error(typeof data?.error === "string" ? data.error : `Teve returned HTTP ${response.status}.`), { status: response.status, code: data?.code });
        }
        return data;
    };
    const interactionPath = (sessionId) => `${createEveSessionRoutePath(sessionId)}/interactions`;
    const fulfillmentPath = (sessionId, interactionId, command) => `${interactionPath(sessionId)}/${encodeURIComponent(interactionId)}/${command}`;
    return {
        async sendMessage(sessionId, message, declarations, options = {}) {
            const clientTools = clientToolDeclarations(declarations);
            const { signal, turnPolicy, idempotencyKey, clientContext } = options;
            return request(sessionId === undefined ? EVE_SESSION_ROUTE_PATH : createEveSessionRoutePath(sessionId), { message, clientTools, turnPolicy, idempotencyKey, clientContext }, signal);
        },
        async compactSession(sessionId, signal) {
            const { deliveryId } = await client.sessions.attach(sessionId).compact({ signal });
            return { sessionId, deliveryId };
        },
        async withdrawMessage(sessionId, deliveryId, signal) {
            const { status } = await request(`${createEveSessionRoutePath(sessionId)}/withdraw`, { deliveryId }, signal);
            return { status };
        },
        async pendingInteractions(sessionId, signal) {
            const { interactions } = await request(interactionPath(sessionId), undefined, signal);
            return interactions;
        },
        claimTool(sessionId, interactionId, claim, signal) {
            return request(fulfillmentPath(sessionId, interactionId, "claim"), { claim }, signal);
        },
        async submitToolResult(sessionId, interactionId, claim, result, signal) {
            return request(fulfillmentPath(sessionId, interactionId, "result"), { ...clientJson(result, "Client tool result", 65 * 1024, true).value, claim }, signal);
        },
    };
}
