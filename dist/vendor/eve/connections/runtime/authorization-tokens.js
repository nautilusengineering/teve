import { ContextKey } from "../../context/key.js";
export const ConnectionAuthorizationTokensKey = new ContextKey("eve.connectionAuthorizationTokens");
export function readCachedToken(ctx, authorizationScope, principalKey) {
    const entry = ctx.get(ConnectionAuthorizationTokensKey)?.[authorizationScope]?.[principalKey];
    if (entry === undefined)
        return undefined;
    if (entry.expiresAt !== undefined && entry.expiresAt <= Date.now()) {
        return undefined;
    }
    return entry;
}
export function writeCachedToken(ctx, authorizationScope, principalKey, token) {
    const existing = ctx.get(ConnectionAuthorizationTokensKey) ?? {};
    const perScope = existing[authorizationScope] ?? {};
    asContainer(ctx).setVirtualContext(ConnectionAuthorizationTokensKey, {
        ...existing,
        [authorizationScope]: { ...perScope, [principalKey]: token },
    });
}
export function evictCachedToken(ctx, authorizationScope, principalKey) {
    const existing = ctx.get(ConnectionAuthorizationTokensKey);
    const perScope = existing?.[authorizationScope];
    if (existing === undefined || perScope === undefined)
        return;
    if (perScope[principalKey] === undefined)
        return;
    const { [principalKey]: _removed, ...rest } = perScope;
    asContainer(ctx).setVirtualContext(ConnectionAuthorizationTokensKey, {
        ...existing,
        [authorizationScope]: rest,
    });
}
function asContainer(ctx) {
    return ctx;
}
