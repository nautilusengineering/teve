import { createHash } from "node:crypto";
import { contextStorage } from "../../sandbox/shims/context.js";
import { ContextKey } from "../../vendor/eve/context/key.js";
import { temporalScheduleProvider } from "../temporal.js";
export const ScheduleHostKey = new ContextKey("teve.scheduleHost");
/**
 * Copied from runtime/schedules/dispatch-occurrence.ts in vercel/eve@08034cde67d2.
 * Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
 */
function deriveScheduleNamespace(application, collection, scope) {
    if (application.trim().length === 0)
        throw new Error("Schedule application must not be empty.");
    const digest = createHash("sha256")
        .update(JSON.stringify(["eve-schedule-namespace-v2", application, collection, scope]))
        .digest("base64url");
    return `eve-${digest}`;
}
export function createScheduleProviderContext(input) {
    const host = contextStorage.getStore()?.get(ScheduleHostKey);
    const namespace = input.namespace ?? deriveScheduleNamespace(host?.agent ?? input.application, input.collection, input.scope);
    return {
        abortSignal: input.abortSignal,
        collection: input.collection,
        namespace,
        operationId: input.operationId,
        target: {
            key: input.application,
            ...(host !== undefined && {
                deliver: (delivery) => host.deliver({ collection: input.collection, namespace, delivery }),
            }),
        },
    };
}
export const requireCompiledBundle = (_context) => ({
    compiledArtifactsSource: undefined,
});
export const installedDurableHost = () => undefined;
export const installedInProcessRuntime = () => undefined;
export const activeSessionRuntime = (_input) => {
    throw new Error("teve has no eve session runtime.");
};
export const vercelScheduleProvider = temporalScheduleProvider;
export function defineSchedule(definition) {
    return definition;
}
// Authored-definition checks are adapted from internal/authored-module.ts in vercel/eve@08034cde67d2.
// Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
export { expectObjectRecord, expectOnlyKnownKeys } from "../../shared.js";
export function expectAgentToolExposure(value, message) {
    if (value === "deferred")
        return value;
    if (typeof value !== "boolean")
        throw new Error(`${message} Expected "tool" to be true, false, or "deferred".`);
    return value;
}
