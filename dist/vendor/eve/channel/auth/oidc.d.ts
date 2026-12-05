import type { ResolvedOidcAuthStrategy, RouteStrategyAuthenticationResult } from "./types.js";
export declare function authenticateOidcStrategy(input: {
    readonly token: string;
    readonly strategy: ResolvedOidcAuthStrategy;
}): Promise<RouteStrategyAuthenticationResult>;
