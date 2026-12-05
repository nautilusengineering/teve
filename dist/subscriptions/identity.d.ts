import type { SessionAuthContext } from "../channels/shims/channel.js";
import { canonicalJson } from "../shared.js";
import { type JsonObject } from "../vendor/eve/shared/json.js";
export { canonicalJson };
export declare function isAnonymousAuth(auth: SessionAuthContext | null): boolean;
export declare function ownerScopeKey(auth: SessionAuthContext | null): string;
export declare function sameSubscriptionCaller(a: SessionAuthContext | null, b: SessionAuthContext | null): boolean;
export declare function heldByCaller(binding: {
    ownerScope: string;
    anonymous: boolean;
    sessionId: string;
    firstExecutionRunId: string;
}, caller: {
    auth: SessionAuthContext | null;
    sessionId: string;
    firstExecutionRunId: string;
}): boolean;
/** Copies JSON data without treating keys like "__proto__" as setters. */
export declare function parseSubscriptionJsonObject(value: unknown): JsonObject;
