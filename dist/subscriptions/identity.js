import { canonicalJson } from "../shared.js";
import { isJsonObjectValue } from "../vendor/eve/shared/json.js";
export { canonicalJson };
export function isAnonymousAuth(auth) {
    return auth === null || auth.principalType === "anonymous";
}
export function ownerScopeKey(auth) {
    if (auth === null)
        return canonicalJson(["anonymous", null]);
    const attributes = Object.fromEntries(Object.entries(auth.attributes).map(([key, value]) => [
        key,
        typeof value === "string" ? value : [...value].sort(),
    ]));
    return canonicalJson([
        isAnonymousAuth(auth) ? "anonymous" : "authenticated",
        auth.authenticator, auth.principalType, auth.principalId, auth.issuer ?? null, auth.subject ?? null, attributes,
    ]);
}
export function sameSubscriptionCaller(a, b) {
    return ownerScopeKey(a) === ownerScopeKey(b);
}
export function heldByCaller(binding, caller) {
    return binding.anonymous === isAnonymousAuth(caller.auth) &&
        binding.ownerScope === ownerScopeKey(caller.auth) &&
        (!binding.anonymous ||
            (binding.sessionId === caller.sessionId && binding.firstExecutionRunId === caller.firstExecutionRunId));
}
/** Copies JSON data without treating keys like "__proto__" as setters. */
export function parseSubscriptionJsonObject(value) {
    const ancestors = new WeakSet();
    function copy(input) {
        if (input === null || typeof input === "string" || typeof input === "boolean")
            return input;
        if (typeof input === "number" && Number.isFinite(input))
            return input;
        if (typeof input !== "object" || ancestors.has(input))
            throw new TypeError("Expected a JSON-serializable value.");
        ancestors.add(input);
        let result;
        if (Array.isArray(input)) {
            result = Array.from(input, copy);
        }
        else {
            const prototype = Object.getPrototypeOf(input);
            if (prototype !== null && Object.getPrototypeOf(prototype) !== null) {
                throw new TypeError("Expected a plain JSON object.");
            }
            result = Object.fromEntries(Object.entries(input).flatMap(([key, entry]) => entry === undefined ? [] : [[key, copy(entry)]]));
        }
        ancestors.delete(input);
        return result;
    }
    const object = copy(value);
    if (!isJsonObjectValue(object))
        throw new TypeError("Expected a JSON-serializable object.");
    return object;
}
