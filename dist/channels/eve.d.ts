import { type AuthFn } from "../vendor/eve/public/channels/auth.js";
import { type JsonObject } from "../vendor/eve/shared/json.js";
import type { MessageContent } from "../vendor/eve/shared/message-content.js";
import { type Channel, type SessionAuthContext, type TurnPolicy } from "./shims/channel.js";
export type ClientContextValue = string | readonly string[] | JsonObject;
export interface EveMessageContext {
    readonly eve: {
        readonly caller: SessionAuthContext;
        readonly clientContext?: ClientContextValue;
        readonly request: Request;
        readonly sessionId?: string;
        readonly turnPolicy?: TurnPolicy;
    };
}
export interface EveMessageResult {
    readonly auth: SessionAuthContext | null;
    readonly clientContext?: ClientContextValue;
    readonly turnPolicy?: TurnPolicy;
}
export declare const defaultEveAuth: (ctx: EveMessageContext) => SessionAuthContext;
export interface EveChannelConfig {
    readonly onMessage?: (ctx: EveMessageContext, message: MessageContent) => EveMessageResult | Promise<EveMessageResult>;
    /** The first policy that authenticates the caller wins. The health route is public. */
    readonly auth: AuthFn<Request> | readonly AuthFn<Request>[];
    /** A request can override the default turn policy. */
    readonly turnPolicy?: TurnPolicy;
    readonly allowClientTools?: boolean;
}
/** The channel that `eveChannel` returns. */
export type EveChannel = Channel;
/** Defines the authenticated session routes under /eve/v1. */
export declare function eveChannel(input: EveChannelConfig): EveChannel;
