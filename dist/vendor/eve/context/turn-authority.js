import { AuthKey, InitiatorAuthKey, SteeredByKey, TurnDeliveryIdsKey } from "../../../sandbox/shims/context.js";
export function readTurnAuthority(ctx) {
    return {
        current: ctx.get(AuthKey) ?? null,
        deliveryIds: ctx.get(TurnDeliveryIdsKey) ?? [],
        initiator: ctx.get(InitiatorAuthKey) ?? null,
        steeredBy: ctx.get(SteeredByKey) ?? [],
    };
}
export function isTurnSteered(ctx) {
    return (ctx?.get(SteeredByKey) ?? []).length > 0;
}
export function sessionAuthSummary(ctx, options = {}) {
    const authority = readTurnAuthority(ctx);
    const initiator = options.fallbackInitiatorToCurrent === true
        ? (authority.initiator ?? authority.current)
        : authority.initiator;
    return {
        current: authority.current,
        initiator,
        ...(authority.steeredBy.length > 0 && { steeredBy: authority.steeredBy }),
    };
}
export function clearTurnSteeredBy(ctx) {
    ctx.delete(SteeredByKey);
}
