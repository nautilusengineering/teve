// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/sandbox/provider.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { createSandboxEnvironment, } from "../context/sandbox-environment.js";
const DEFAULT_SANDBOX_IDLE_TIMEOUT_MS = 5 * 60_000;
function resolveIdleTimeoutMs(providerName, value) {
    if (value === undefined)
        return DEFAULT_SANDBOX_IDLE_TIMEOUT_MS;
    if (value === false || (typeof value === "number" && Number.isFinite(value) && value >= 0))
        return value;
    throw new Error(`Sandbox provider "${providerName}" received idleTimeoutMs ${typeof value === "string" ? JSON.stringify(value) : String(value)}. ` +
        "Pass a non-negative number of milliseconds, 0 to stop the sandbox as soon as the session goes idle, or false to never stop it.");
}
/** Defines a sandbox provider from a connection and a lifecycle. */
export function defineSandboxProvider(definition) {
    return {
        name: definition.name,
        environment(options) {
            const { idleTimeoutMs, prepare, ...environmentOptions } = options ?? {};
            return createSandboxEnvironment({
                idleTimeoutMs: resolveIdleTimeoutMs(definition.name, idleTimeoutMs),
                implementation: definition.environment(environmentOptions),
                prepare: prepare,
                providerName: definition.name,
                stateProtocolVersion: definition.stateProtocolVersion ?? 1,
            });
        },
    };
}
