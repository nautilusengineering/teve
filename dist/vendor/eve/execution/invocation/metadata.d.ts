import type { ExternalInvocation, SessionAuthContext } from "../../shared/session-types.js";
export declare const INVOCATION_TOKEN_ATTRIBUTE = "$eve.invocation_token";
export declare const INVOCATION_OWNER_ATTRIBUTE = "$eve.invocation_owner";
export declare function invocationOwnerKey(auth: SessionAuthContext | null): string;
export declare function buildInvocationAttributes(metadata: ExternalInvocation): Readonly<Record<string, string>>;
