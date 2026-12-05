import { type AuthFn } from "../vendor/eve/public/channels/auth.js";
import { type Channel, type TurnPolicy } from "./shims/channel.js";
/** Configures authentication and message delivery for the eve HTTP channel. */
export interface EveChannelConfig {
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
