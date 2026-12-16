// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/context/sandbox-environment.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { ContextContainer, contextStorage } from "../../../sandbox/shims/context.js";
import { eveGlobal } from "../shared/eve-global.js";
import { SANDBOX_ENVIRONMENT_SYMBOL as ENVIRONMENT, SANDBOX_PROVIDER_RUNTIME_SYMBOL as PROVIDER_RUNTIME, } from "../shared/sandbox-session.js";
const SELECTOR_ENVIRONMENT = Symbol.for("eve.sandbox-selector-environment");
const runtimes = eveGlobal("eve.sandbox-constructor-runtimes", () => new WeakMap());
export function createSandboxEnvironment(runtime) {
    const environment = {
        [ENVIRONMENT]: true,
        [PROVIDER_RUNTIME]: runtime,
        provider: runtime.providerName,
        async open(...args) {
            const options = args[0];
            const context = contextStorage.getStore();
            const opener = context === undefined ? undefined : runtimes.get(context);
            if (opener === undefined) {
                throw new Error("Sandbox environments can only open sandboxes inside defineSandbox(). " +
                    "Use `ctx.getSandbox()` to reach the session's sandbox from tools and other runtime code.");
            }
            return (await opener.open({
                environment,
                options,
                provider: runtime,
            }));
        },
    };
    return environment;
}
export function getSandboxEnvironmentRuntime(environment) {
    return environment[PROVIDER_RUNTIME];
}
export function bindSandboxEnvironment(selector, environment) {
    Object.defineProperty(selector, SELECTOR_ENVIRONMENT, { value: environment });
    return selector;
}
export function getBoundSandboxEnvironment(value) {
    const environment = typeof value === "function" ? Reflect.get(value, SELECTOR_ENVIRONMENT) : undefined;
    return isSandboxEnvironment(environment) ? environment : undefined;
}
export function isSandboxEnvironment(value) {
    return (typeof value === "object" &&
        value !== null &&
        Reflect.get(value, ENVIRONMENT) === true &&
        typeof Reflect.get(value, "provider") === "string" &&
        typeof Reflect.get(value, "open") === "function");
}
export async function runWithSandboxConstructorRuntime(runtime, callback) {
    const existing = contextStorage.getStore();
    const context = existing ?? new ContextContainer();
    const previous = runtimes.get(context);
    runtimes.set(context, runtime);
    try {
        return existing === undefined ? await contextStorage.run(context, callback) : await callback();
    }
    finally {
        if (previous === undefined)
            runtimes.delete(context);
        else
            runtimes.set(context, previous);
    }
}
