// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/runtime/connections/identity-hold.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { contextScopeValue, contextStorage, withContextScopeValue, } from "../../../../sandbox/shims/context.js";
import { SteeredByKey } from "../../../../sandbox/shims/context.js";
import { ConnectionAuthorizationFailedError } from "../../connections/errors.js";
const MODEL_CALL = Symbol.for("eve.modelCall");
export function withModelCall(fn) {
    return withContextScopeValue(MODEL_CALL, true, fn);
}
export function steeredModelCall(ctx = contextStorage.getStore()) {
    return contextScopeValue(MODEL_CALL) === true && (ctx?.get(SteeredByKey) ?? []).length > 0;
}
export function turnSteeredMessage(subject) {
    return (`Another person's message joined this turn after its caller last spoke, so ${subject} ` +
        `can't use the caller's identity. Ask the caller to confirm in this conversation, then try again.`);
}
export function holdCallerIdentity(connectionName, ctx, subject = `connection "${connectionName}"`) {
    if (!steeredModelCall(ctx))
        return;
    throw new ConnectionAuthorizationFailedError(connectionName, {
        message: turnSteeredMessage(subject),
        reason: "turn_steered",
        retryable: false,
    });
}
