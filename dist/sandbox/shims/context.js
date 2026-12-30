import { AsyncLocalStorage } from "node:async_hooks";
import { ContextKey } from "../../vendor/eve/context/key.js";
export class ContextContainer {
    values = new Map();
    get(key) {
        return this.values.get(key.name);
    }
    has(key) {
        return this.values.has(key.name);
    }
    require(key) {
        const value = this.get(key);
        if (value === undefined)
            throw new Error(`The tool call has no value for "${key.name}".`);
        return value;
    }
    set(key, updater) {
        const value = typeof updater === "function" ? updater(this.get(key)) : updater;
        this.values.set(key.name, value);
        return value;
    }
    setVirtualContext(key, value) {
        return this.set(key, value);
    }
    ensure(key, create) {
        return this.has(key) ? this.get(key) : this.set(key, create());
    }
    delete(key) {
        return this.values.delete(key.name);
    }
}
const STORAGE = Symbol.for("teve.sandbox-context-storage");
const globals = globalThis;
export const contextStorage = (globals[STORAGE] ??= new AsyncLocalStorage());
const SCOPE = Symbol.for("teve.context-scope-values");
const scopeGlobals = globalThis;
const scopeStorage = (scopeGlobals[SCOPE] ??=
    new AsyncLocalStorage());
export function contextScopeValue(key) {
    return scopeStorage.getStore()?.get(key);
}
export function withContextScopeValue(key, value, fn) {
    const values = new Map(scopeStorage.getStore());
    values.set(key, value);
    return scopeStorage.run(values, fn);
}
export function loadContext() {
    const context = contextStorage.getStore();
    if (context === undefined)
        throw new Error("This function works only inside a teve tool call.");
    return context;
}
export const SandboxKey = new ContextKey("eve.sandbox");
export const AuthKey = new ContextKey("eve.auth");
export const InitiatorAuthKey = new ContextKey("eve.initiatorAuth");
export const SteeredByKey = new ContextKey("eve.steeredBy");
export const TurnDeliveryIdsKey = new ContextKey("eve.turnDeliveryIds");
const UNIDENTIFIED_STEERER = {
    authenticator: "unidentified",
    principalType: "anonymous",
    principalId: "unidentified",
    attributes: {},
};
export function setSteeredBy(container, steeredBy, steeredByUnidentified) {
    if (steeredBy !== undefined && steeredBy.length > 0) {
        container.set(SteeredByKey, steeredBy);
    }
    else if (steeredByUnidentified === true) {
        container.set(SteeredByKey, [UNIDENTIFIED_STEERER]);
    }
}
export const SessionIdKey = new ContextKey("eve.sessionId");
export const ContinuationTokenKey = new ContextKey("eve.continuationToken");
export const ChannelInstrumentationKey = new ContextKey("eve.channelInstrumentation");
export const ScheduleIdKey = new ContextKey("eve.scheduleId");
export const ScheduleInstanceKey = new ContextKey("eve.scheduleInstance");
export const OccurrenceIdKey = new ContextKey("eve.scheduleOccurrenceId");
