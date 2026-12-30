import { type ClientToolDeclaration } from "./client-tool-schema.js";
import type { ClientToolReceipt, ClientToolResult, PendingInteraction } from "./interactions.js";
import { createToolClaim } from "./shared.js";
import type { WithdrawResult } from "./types.js";
import { Client } from "./vendor/eve/client/client.js";
import type { ClientOptions } from "./vendor/eve/client/types.js";
import type { MessageContent } from "./vendor/eve/shared/message-content.js";
import type { ClientContextValue } from "./channels/eve.js";
export { SessionStore, type ReplaceSessionOptions } from "./vendor/eve/client/session-store.js";
export type { SessionSnapshot } from "./vendor/eve/client/types.js";
export declare const TEVE_CREATE_OPERATION_PATH = "/eve/v1/session/operations";
export declare const TEVE_CREATE_OPERATION_ID = "x-teve-operation-id";
export declare const TEVE_CREATE_OPERATION_SCOPE = "x-teve-operation-scope";
export type { ClientToolDeclaration, ClientToolReceipt, ClientToolResult, PendingInteraction };
export interface ClientToolMessageOptions {
    clientContext?: ClientContextValue;
    signal?: AbortSignal;
    turnPolicy?: "steer" | "queue";
    idempotencyKey?: string;
}
type DeliveryReceipt = {
    sessionId: string;
    deliveryId: string;
};
/** Make one secret for each interaction and retain it through retries. */
export { createToolClaim };
/** The client-tool routes use the same auth and header resolution as eve's HTTP client. */
export declare function createTeveHttpClient(options: ClientOptions | Client): {
    sendMessage(sessionId: string | undefined, message: MessageContent, declarations: readonly ClientToolDeclaration[], options?: ClientToolMessageOptions): Promise<DeliveryReceipt>;
    compactSession(sessionId: string, signal?: AbortSignal): Promise<DeliveryReceipt>;
    withdrawMessage(sessionId: string, deliveryId: string, signal?: AbortSignal): Promise<WithdrawResult>;
    pendingInteractions(sessionId: string, signal?: AbortSignal): Promise<PendingInteraction[]>;
    claimTool(sessionId: string, interactionId: string, claim: string, signal?: AbortSignal): Promise<ClientToolReceipt>;
    submitToolResult(sessionId: string, interactionId: string, claim: string, result: ClientToolResult, signal?: AbortSignal): Promise<ClientToolReceipt>;
};
export type TeveHttpClient = ReturnType<typeof createTeveHttpClient>;
