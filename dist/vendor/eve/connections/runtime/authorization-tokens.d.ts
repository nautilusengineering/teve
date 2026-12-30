import type { AlsContext } from "../../../../sandbox/shims/context.js";
import { ContextKey } from "../../context/key.js";
import type { TokenResult } from "../../shared/connection-types.js";
export declare const ConnectionAuthorizationTokensKey: ContextKey<Readonly<Record<string, Readonly<Record<string, TokenResult>>>>>;
export declare function readCachedToken(ctx: AlsContext, authorizationScope: string, principalKey: string): TokenResult | undefined;
export declare function writeCachedToken(ctx: AlsContext, authorizationScope: string, principalKey: string, token: TokenResult): void;
export declare function evictCachedToken(ctx: AlsContext, authorizationScope: string, principalKey: string): void;
