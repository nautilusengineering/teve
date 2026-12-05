import type { SessionAuthContext } from "../../../channels/shims/channel.js";
export declare function principalIdentity(auth: SessionAuthContext): readonly string[];
export declare function isAnonymousPrincipal(auth: SessionAuthContext): boolean;
export declare const ANONYMOUS_SESSION_AUTH_CONTEXT: SessionAuthContext;
