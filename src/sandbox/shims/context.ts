import { AsyncLocalStorage } from "node:async_hooks";
import { type ContextAccessor, ContextKey } from "../../vendor/eve/context/key.js";
import type { SandboxSession } from "../../vendor/eve/shared/sandbox-session.js";
import type { SessionAuthContext } from "../../channels/shims/channel.js";

export type { SessionAuthContext };

export class ContextContainer implements ContextAccessor {
  private readonly values = new Map<string, unknown>();

  get<T>(key: ContextKey<T>): T | undefined {
    return this.values.get(key.name) as T | undefined;
  }

  has<T>(key: ContextKey<T>): boolean {
    return this.values.has(key.name);
  }

  require<T>(key: ContextKey<T>): T {
    const value = this.get(key);
    if (value === undefined) throw new Error(`The tool call has no value for "${key.name}".`);
    return value;
  }

  set<T>(key: ContextKey<T>, updater: T | ((current: T | undefined) => T)): T {
    const value =
      typeof updater === "function" ? (updater as (current: T | undefined) => T)(this.get(key)) : updater;
    this.values.set(key.name, value);
    return value;
  }

  setVirtualContext<T>(key: ContextKey<T>, value: T): T {
    return this.set(key, value);
  }

  ensure<T>(key: ContextKey<T>, create: () => T): T {
    return this.has(key) ? (this.get(key) as T) : this.set(key, create());
  }

  delete<T>(key: ContextKey<T>): boolean {
    return this.values.delete(key.name);
  }
}

export type AlsContext = ContextContainer;

const STORAGE = Symbol.for("teve.sandbox-context-storage");
const globals = globalThis as typeof globalThis & { [STORAGE]?: AsyncLocalStorage<AlsContext> };

export const contextStorage: AsyncLocalStorage<AlsContext> = (globals[STORAGE] ??= new AsyncLocalStorage<AlsContext>());

const SCOPE = Symbol.for("teve.context-scope-values");
const scopeGlobals = globalThis as typeof globalThis & { [SCOPE]?: AsyncLocalStorage<ReadonlyMap<symbol, unknown>> };
const scopeStorage: AsyncLocalStorage<ReadonlyMap<symbol, unknown>> = (scopeGlobals[SCOPE] ??=
  new AsyncLocalStorage<ReadonlyMap<symbol, unknown>>());

export function contextScopeValue<T>(key: symbol): T | undefined {
  return scopeStorage.getStore()?.get(key) as T | undefined;
}

export function withContextScopeValue<T>(key: symbol, value: unknown, fn: () => T): T {
  const values = new Map(scopeStorage.getStore());
  values.set(key, value);
  return scopeStorage.run(values, fn);
}

export function loadContext(): AlsContext {
  const context = contextStorage.getStore();
  if (context === undefined) throw new Error("This function works only inside a teve tool call.");
  return context;
}

export const SandboxKey = new ContextKey<{ get(): Promise<SandboxSession | null> }>("eve.sandbox");

export const AuthKey = new ContextKey<SessionAuthContext | null>("eve.auth");

export interface SessionAuth {
  readonly current: SessionAuthContext | null;
  readonly initiator: SessionAuthContext | null;
}

export const InitiatorAuthKey = new ContextKey<SessionAuthContext | null>("eve.initiatorAuth");
export const SteeredByKey = new ContextKey<readonly SessionAuthContext[]>("eve.steeredBy");
export const TurnDeliveryIdsKey = new ContextKey<readonly string[]>("eve.turnDeliveryIds");

const UNIDENTIFIED_STEERER: SessionAuthContext = {
  authenticator: "unidentified",
  principalType: "anonymous",
  principalId: "unidentified",
  attributes: {},
};

export function setSteeredBy(
  container: ContextContainer,
  steeredBy: readonly SessionAuthContext[] | undefined,
  steeredByUnidentified?: true,
): void {
  if (steeredBy !== undefined && steeredBy.length > 0) {
    container.set(SteeredByKey, steeredBy);
  } else if (steeredByUnidentified === true) {
    container.set(SteeredByKey, [UNIDENTIFIED_STEERER]);
  }
}
export const SessionIdKey = new ContextKey<string>("eve.sessionId");
export const ContinuationTokenKey = new ContextKey<string>("eve.continuationToken");
export const ChannelInstrumentationKey = new ContextKey<{
  readonly kind: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}>("eve.channelInstrumentation");
export const ScheduleIdKey = new ContextKey<string>("eve.scheduleId");
export const ScheduleInstanceKey = new ContextKey<string>("eve.scheduleInstance");
export const OccurrenceIdKey = new ContextKey<string>("eve.scheduleOccurrenceId");

export interface SessionTurn {
  readonly id: string;
  readonly sequence: number;
}

export type SessionParent = never;
