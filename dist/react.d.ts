import { type ClientToolDeclaration, type ClientToolMessageOptions, type ClientToolResult, type TeveHttpClient } from "./http-client.js";
import { type UseEveAgentOptions } from "./vendor/eve/client/frameworks/react/use-eve-agent.js";
import type { SendTurnOptions } from "./vendor/eve/client/types.js";
import type { MessageContent } from "./vendor/eve/shared/message-content.js";
export * from "./vendor/eve/client/frameworks/react/use-eve-agent.js";
export { createToolClaim } from "./http-client.js";
export interface UseTeveAgentOptions extends UseEveAgentOptions {
    /** Supply the matching HTTP client when attaching a ClientSession with its own transport configuration. */
    httpClient?: TeveHttpClient;
}
/** Adds Teve's client tool operations to the eve session binding. */
export declare function useTeveAgent({ httpClient, ...options }?: UseTeveAgentOptions): {
    messages: readonly import("./vendor/eve/client/message-types.js").EveMessage<Readonly<Record<string, import("./vendor/eve/shared/json.js").JsonValue>>>[];
    agents: Readonly<Record<string, import("./vendor/eve/client/conversation-state.js").ConversationAgentSession>>;
    view: import("./vendor/eve/protocol/session-projection/session-view.js").SessionView;
    error: Error | undefined;
    events: readonly import("./vendor/eve/protocol/session-event.js").SessionStreamEvent[];
    session: import("./vendor/eve/client/types.js").ClientSessionState | undefined;
    status: import("./vendor/eve/client/session-store-state.js").SessionStoreStatus;
    cancel: () => Promise<import("./vendor/eve/shared/delivery.js").Delivery>;
    follow: (receipt: Pick<import("./vendor/eve/shared/delivery.js").Delivery, "sessionId" | "deliveryId">) => void;
    resume: () => Promise<void>;
    prewarm: () => Promise<void>;
    newSession: () => void;
    end: () => Promise<import("./vendor/eve/shared/delivery.js").Delivery>;
    clear: () => Promise<import("./vendor/eve/shared/delivery.js").Delivery>;
    compact: () => Promise<import("./vendor/eve/shared/delivery.js").Delivery>;
    respond: <TOutput = unknown>(answers: Parameters<import("./vendor/eve/client/session.js").ClientSession["respond"]>[0], options?: import("./vendor/eve/client/types.js").RespondTurnOptions<TOutput>) => Promise<import("./vendor/eve/shared/delivery.js").Delivery<TOutput>>;
    replaceSession: (snapshot: import("./http-client.js").SessionSnapshot, options?: import("./http-client.js").ReplaceSessionOptions) => Promise<void>;
    send: <TOutput = unknown>(message: MessageContent, sendOptions?: SendTurnOptions<TOutput>) => Promise<import("./vendor/eve/shared/delivery.js").Delivery<TOutput>>;
    sendWithClientTools: (message: MessageContent, declarations: readonly ClientToolDeclaration[], sendOptions?: ClientToolMessageOptions) => Promise<{
        sessionId: string;
        deliveryId: string;
    }>;
    withdrawMessage: (deliveryId: string, signal?: AbortSignal) => Promise<import("./types.js").WithdrawResult>;
    pendingInteractions: (signal?: AbortSignal) => Promise<import("./interactions.js").PendingInteraction[]>;
    claimTool: (interactionId: string, claim: string, signal?: AbortSignal) => Promise<import("./interactions.js").ClientToolReceipt>;
    submitToolResult: (interactionId: string, claim: string, result: ClientToolResult, signal?: AbortSignal) => Promise<import("./interactions.js").ClientToolReceipt>;
};
