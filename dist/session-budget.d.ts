export interface TokenUsage {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    costUsd?: number;
    marketCostUsd?: number;
}
export type SessionUsageLimit = (usage: {
    readonly total: TokenUsage;
    readonly window: TokenUsage;
}) => boolean;
export type SessionUsageExceedPolicy = "ask" | "fail";
export interface SessionUsageLimitConfig {
    readonly limit: SessionUsageLimit;
    readonly onExceed?: SessionUsageExceedPolicy;
}
export type SessionUsageLimitSetting = SessionUsageLimit | SessionUsageLimitConfig;
export type SessionUsagePolicy = false | {
    revision: string;
    onExceed: SessionUsageExceedPolicy;
};
export declare const ZERO_USAGE: TokenUsage;
export declare const DEFAULT_SESSION_USAGE_LIMIT: SessionUsageLimit;
export declare const SESSION_USAGE_LIMIT_REACHED: {
    readonly code: "SESSION_USAGE_LIMIT_REACHED";
    readonly message: "The session reached its usage limit.";
};
export type SessionUsageError = typeof SESSION_USAGE_LIMIT_REACHED & {
    details: {
        total: TokenUsage;
        window: TokenUsage;
    };
};
export declare function addTokenUsage(a: TokenUsage, b: TokenUsage): TokenUsage;
export declare function usageSince(total: TokenUsage, start?: TokenUsage): TokenUsage;
export declare function readSessionUsageLimit(limits: unknown, file: string): SessionUsageLimitConfig | false | undefined;
type ProviderCosts = Pick<TokenUsage, "costUsd" | "marketCostUsd">;
export declare function providerCosts(metadata?: Readonly<Record<string, unknown>>): ProviderCosts;
export declare function readTokenUsage(usage: {
    inputTokens: {
        total?: number;
        cacheRead?: number;
        cacheWrite?: number;
    };
    outputTokens: {
        total?: number;
    };
} | undefined, costs: ProviderCosts): TokenUsage | undefined;
export {};
