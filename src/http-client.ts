import { clientJson, clientToolDeclarations, type ClientToolDeclaration } from "./client-tool-schema.js";
import type { ClientToolReceipt, ClientToolResult, PendingInteraction } from "./interactions.js";
import { createToolClaim } from "./shared.js";
import type { WithdrawResult } from "./types.js";
import { Client } from "./vendor/eve/client/client.js";
import type { ClientOptions } from "./vendor/eve/client/types.js";
import { createEveSessionRoutePath, EVE_SESSION_ROUTE_PATH } from "./vendor/eve/protocol/routes.js";
import type { MessageContent } from "./vendor/eve/shared/message-content.js";
import type { ClientContextValue } from "./channels/eve.js";

export { SessionStore, type ReplaceSessionOptions } from "./vendor/eve/client/session-store.js";
export type { SessionSnapshot } from "./vendor/eve/client/types.js";
export const TEVE_CREATE_OPERATION_PATH = `${EVE_SESSION_ROUTE_PATH}/operations`;
export const TEVE_CREATE_OPERATION_ID = "x-teve-operation-id";
export const TEVE_CREATE_OPERATION_SCOPE = "x-teve-operation-scope";

export type { ClientToolDeclaration, ClientToolReceipt, ClientToolResult, PendingInteraction };

export interface ClientToolMessageOptions {
  clientContext?: ClientContextValue;
  signal?: AbortSignal;
  turnPolicy?: "steer" | "queue";
  idempotencyKey?: string;
}

type DeliveryReceipt = { sessionId: string; deliveryId: string };

/** Make one secret for each interaction and retain it through retries. */
export { createToolClaim };

/** The client-tool routes use the same auth and header resolution as eve's HTTP client. */
export function createTeveHttpClient(options: ClientOptions | Client) {
  const client = options instanceof Client ? options : new Client(options);
  const request = async <T>(path: string, body?: object, signal?: AbortSignal): Promise<T> => {
    const response = await client.fetch(path, {
      signal,
      ...(body !== undefined && {
        method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" },
      }),
    });
    const data = await response.json().catch(() => undefined) as { ok?: unknown; error?: unknown; code?: unknown } | undefined;
    signal?.throwIfAborted();
    if (!response.ok || data?.ok !== true) {
      throw Object.assign(new Error(typeof data?.error === "string" ? data.error : `Teve returned HTTP ${response.status}.`),
        { status: response.status, code: data?.code });
    }
    return data as T;
  };
  const interactionPath = (sessionId: string) => `${createEveSessionRoutePath(sessionId)}/interactions`;
  const fulfillmentPath = (sessionId: string, interactionId: string, command: "claim" | "result") =>
    `${interactionPath(sessionId)}/${encodeURIComponent(interactionId)}/${command}`;

  return {
    async sendMessage(sessionId: string | undefined, message: MessageContent, declarations: readonly ClientToolDeclaration[], options: ClientToolMessageOptions = {}) {
      const clientTools = clientToolDeclarations(declarations);
      const { signal, turnPolicy, idempotencyKey, clientContext } = options;
      return request<DeliveryReceipt>(sessionId === undefined ? EVE_SESSION_ROUTE_PATH : createEveSessionRoutePath(sessionId),
        { message, clientTools, turnPolicy, idempotencyKey, clientContext }, signal);
    },
    async compactSession(sessionId: string, signal?: AbortSignal): Promise<DeliveryReceipt> {
      const { deliveryId } = await client.sessions.attach(sessionId).compact({ signal });
      return { sessionId, deliveryId };
    },
    async withdrawMessage(sessionId: string, deliveryId: string, signal?: AbortSignal): Promise<WithdrawResult> {
      const { status } = await request<WithdrawResult>(`${createEveSessionRoutePath(sessionId)}/withdraw`, { deliveryId }, signal);
      return { status };
    },
    async pendingInteractions(sessionId: string, signal?: AbortSignal) {
      const { interactions } = await request<{ interactions: PendingInteraction[] }>(interactionPath(sessionId), undefined, signal);
      return interactions;
    },
    claimTool(sessionId: string, interactionId: string, claim: string, signal?: AbortSignal) {
      return request<ClientToolReceipt>(fulfillmentPath(sessionId, interactionId, "claim"), { claim }, signal);
    },
    async submitToolResult(sessionId: string, interactionId: string, claim: string, result: ClientToolResult, signal?: AbortSignal) {
      return request<ClientToolReceipt>(fulfillmentPath(sessionId, interactionId, "result"),
        { ...clientJson(result, "Client tool result", 65 * 1024, true).value as ClientToolResult, claim }, signal);
    },
  };
}

export type TeveHttpClient = ReturnType<typeof createTeveHttpClient>;
