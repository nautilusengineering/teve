import type { SessionAuthContext } from "./shims/channel.js";
export interface ForwardedSessionPrincipal {
    readonly current: SessionAuthContext;
    readonly initiator: SessionAuthContext;
}
export type TrustedForwarders = (forwarder: SessionAuthContext, assertion: {
    readonly principal?: ForwardedSessionPrincipal;
}) => boolean | Promise<boolean>;
export declare function forwardedPrincipal(value: unknown, caller: SessionAuthContext, trust?: TrustedForwarders): Promise<{
    current: SessionAuthContext;
    initiator?: SessionAuthContext;
} | Response>;
