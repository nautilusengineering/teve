import type { SessionAuthContext } from "../channels/shims/channel.js";
import { canonicalJson } from "../shared.js";
import { isJsonObjectValue, type JsonObject, type JsonValue } from "../vendor/eve/shared/json.js";

export { canonicalJson };

export function isAnonymousAuth(auth: SessionAuthContext | null): boolean {
  return auth === null || auth.principalType === "anonymous";
}

export function ownerScopeKey(auth: SessionAuthContext | null): string {
  if (auth === null) return canonicalJson(["anonymous", null]);
  const attributes = Object.fromEntries(
    Object.entries(auth.attributes).map(([key, value]) => [
      key,
      typeof value === "string" ? value : [...value].sort(),
    ])
  );
  return canonicalJson([
    isAnonymousAuth(auth) ? "anonymous" : "authenticated",
    auth.authenticator, auth.principalType, auth.principalId, auth.issuer ?? null, auth.subject ?? null, attributes,
  ]);
}

export function sameSubscriptionCaller(a: SessionAuthContext | null, b: SessionAuthContext | null): boolean {
  return ownerScopeKey(a) === ownerScopeKey(b);
}

export function heldByCaller(
  binding: { ownerScope: string; anonymous: boolean; sessionId: string; firstExecutionRunId: string },
  caller: { auth: SessionAuthContext | null; sessionId: string; firstExecutionRunId: string }
): boolean {
  return binding.anonymous === isAnonymousAuth(caller.auth) &&
    binding.ownerScope === ownerScopeKey(caller.auth) &&
    (!binding.anonymous ||
      (binding.sessionId === caller.sessionId && binding.firstExecutionRunId === caller.firstExecutionRunId));
}

/** Copies JSON data without treating keys like "__proto__" as setters. */
export function parseSubscriptionJsonObject(value: unknown): JsonObject {
  const ancestors = new WeakSet<object>();
  function copy(input: unknown): JsonValue {
    if (input === null || typeof input === "string" || typeof input === "boolean") return input;
    if (typeof input === "number" && Number.isFinite(input)) return input;
    if (typeof input !== "object" || ancestors.has(input)) throw new TypeError("Expected a JSON-serializable value.");

    ancestors.add(input);
    let result: JsonValue;
    if (Array.isArray(input)) {
      result = Array.from(input, copy);
    } else {
      const prototype = Object.getPrototypeOf(input);
      if (prototype !== null && Object.getPrototypeOf(prototype) !== null) {
        throw new TypeError("Expected a plain JSON object.");
      }
      result = Object.fromEntries(Object.entries(input).flatMap(([key, entry]) =>
        entry === undefined ? [] : [[key, copy(entry)]]
      ));
    }
    ancestors.delete(input);
    return result;
  }

  const object = copy(value);
  if (!isJsonObjectValue(object)) throw new TypeError("Expected a JSON-serializable object.");
  return object;
}
