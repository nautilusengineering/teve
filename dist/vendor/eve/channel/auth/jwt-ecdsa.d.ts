import type { ResolvedJwtEcdsaAuthStrategy, RouteStrategyAuthenticationResult } from "./types.js";
export declare function authenticateJwtEcdsaStrategy(input: {
    readonly token: string;
    readonly strategy: ResolvedJwtEcdsaAuthStrategy;
}): Promise<RouteStrategyAuthenticationResult>;
