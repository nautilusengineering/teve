import type { JWTPayload } from "jose";
import type { AuthenticatedCallerPrincipal, ResolvedTokenClaimMatchers } from "./types.js";
export declare function areTokenClaimMatchersSatisfied(payload: JWTPayload, matchers: ResolvedTokenClaimMatchers): boolean;
export declare function createJwtAuthenticatedCallerPrincipal(input: {
    readonly authenticator: AuthenticatedCallerPrincipal["authenticator"];
    readonly issuerClaims?: readonly string[];
    readonly payload: JWTPayload;
    readonly principalType: AuthenticatedCallerPrincipal["principalType"];
    readonly subjectClaim?: string;
}): AuthenticatedCallerPrincipal;
