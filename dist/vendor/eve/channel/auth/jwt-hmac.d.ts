import type { ResolvedJwtHmacAuthStrategy, RouteStrategyAuthenticationResult } from "./types.js";
export declare function authenticateJwtHmacStrategy(input: {
    readonly token: string;
    readonly strategy: ResolvedJwtHmacAuthStrategy;
}): Promise<RouteStrategyAuthenticationResult>;
