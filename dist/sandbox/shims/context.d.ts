import { AsyncLocalStorage } from "node:async_hooks";
import { type ContextAccessor, ContextKey } from "../../vendor/eve/context/key.js";
import type { SandboxSession } from "../../vendor/eve/shared/sandbox-session.js";
import type { SessionAuthContext } from "../../channels/shims/channel.js";
export type { SessionAuthContext };
export declare class ContextContainer implements ContextAccessor {
    private readonly values;
    get<T>(key: ContextKey<T>): T | undefined;
    has<T>(key: ContextKey<T>): boolean;
    require<T>(key: ContextKey<T>): T;
    set<T>(key: ContextKey<T>, updater: T | ((current: T | undefined) => T)): T;
    setVirtualContext<T>(key: ContextKey<T>, value: T): T;
    ensure<T>(key: ContextKey<T>, create: () => T): T;
    delete<T>(key: ContextKey<T>): boolean;
}
export type AlsContext = ContextContainer;
export declare const contextStorage: AsyncLocalStorage<AlsContext>;
export declare function contextScopeValue<T>(key: symbol): T | undefined;
export declare function withContextScopeValue<T>(key: symbol, value: unknown, fn: () => T): T;
export declare function loadContext(): AlsContext;
export declare const SandboxKey: ContextKey<{
    get(): Promise<SandboxSession | null>;
}>;
export declare const AuthKey: ContextKey<SessionAuthContext | null>;
export interface SessionAuth {
    readonly current: SessionAuthContext | null;
    readonly initiator: SessionAuthContext | null;
}
export declare const InitiatorAuthKey: ContextKey<SessionAuthContext | null>;
export declare const SteeredByKey: ContextKey<readonly SessionAuthContext[]>;
export declare const TurnDeliveryIdsKey: ContextKey<readonly string[]>;
export declare function setSteeredBy(container: ContextContainer, steeredBy: readonly SessionAuthContext[] | undefined, steeredByUnidentified?: true): void;
export declare const SessionIdKey: ContextKey<string>;
export declare const ContinuationTokenKey: ContextKey<string>;
export declare const ChannelInstrumentationKey: ContextKey<{
    readonly kind: string;
    readonly metadata?: Readonly<Record<string, unknown>>;
}>;
export declare const ScheduleIdKey: ContextKey<string>;
export declare const ScheduleInstanceKey: ContextKey<string>;
export declare const OccurrenceIdKey: ContextKey<string>;
export interface SessionTurn {
    readonly id: string;
    readonly sequence: number;
}
export type SessionParent = never;
