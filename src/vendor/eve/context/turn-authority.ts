// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/context/turn-authority.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import type { SessionAuthContext } from "../shared/session-types.js";
import type { ContextContainer } from "../../../sandbox/shims/context.js";
import type { ContextReader } from "./key.js";
import { AuthKey, InitiatorAuthKey, SteeredByKey, TurnDeliveryIdsKey } from "../../../sandbox/shims/context.js";

export interface TurnAuthority {
  readonly current: SessionAuthContext | null;
  readonly deliveryIds: readonly string[];
  readonly initiator: SessionAuthContext | null;
  readonly steeredBy: readonly SessionAuthContext[];
}

export interface SessionAuthSummary {
  readonly current: SessionAuthContext | null;
  readonly initiator: SessionAuthContext | null;
  readonly steeredBy?: readonly SessionAuthContext[];
}

export function readTurnAuthority(ctx: Pick<ContextReader, "get">): TurnAuthority {
  return {
    current: ctx.get(AuthKey) ?? null,
    deliveryIds: ctx.get(TurnDeliveryIdsKey) ?? [],
    initiator: ctx.get(InitiatorAuthKey) ?? null,
    steeredBy: ctx.get(SteeredByKey) ?? [],
  };
}

export function isTurnSteered(ctx: Pick<ContextReader, "get"> | undefined): boolean {
  return (ctx?.get(SteeredByKey) ?? []).length > 0;
}

export function sessionAuthSummary(
  ctx: Pick<ContextReader, "get">,
  options: { readonly fallbackInitiatorToCurrent?: boolean } = {},
): SessionAuthSummary {
  const authority = readTurnAuthority(ctx);
  const initiator =
    options.fallbackInitiatorToCurrent === true
      ? (authority.initiator ?? authority.current)
      : authority.initiator;
  return {
    current: authority.current,
    initiator,
    ...(authority.steeredBy.length > 0 && { steeredBy: authority.steeredBy }),
  };
}

export function clearTurnSteeredBy(ctx: Pick<ContextContainer, "delete">): void {
  ctx.delete(SteeredByKey);
}
