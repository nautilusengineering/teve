import type { SessionAuthContext } from "../shared/session-types.js";
import type { ContextContainer } from "../../../sandbox/shims/context.js";
import type { ContextReader } from "./key.js";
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
export declare function readTurnAuthority(ctx: Pick<ContextReader, "get">): TurnAuthority;
export declare function isTurnSteered(ctx: Pick<ContextReader, "get"> | undefined): boolean;
export declare function sessionAuthSummary(ctx: Pick<ContextReader, "get">, options?: {
    readonly fallbackInitiatorToCurrent?: boolean;
}): SessionAuthSummary;
export declare function clearTurnSteeredBy(ctx: Pick<ContextContainer, "delete">): void;
