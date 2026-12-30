import type { ResolvedHttpBasicAuthStrategy, RouteStrategyAuthenticationResult } from "./types.js";
export declare function authenticateHttpBasicStrategy(input: {
    readonly authorization: string;
    readonly strategy: ResolvedHttpBasicAuthStrategy;
}): RouteStrategyAuthenticationResult;
export declare function isHttpBasicStrategyConfigured(strategy: {
    readonly password: string;
    readonly username: string;
}): boolean;
