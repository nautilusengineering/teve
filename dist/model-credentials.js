import { ApplicationFailure } from "@temporalio/common";
import { assertAuthKey } from "./vendor/eve/shared/validate-authorization.js";
const MODEL = Symbol.for("teve.model-definition");
export function defineModel({ id, authKey, auth, create }) {
    if (typeof id !== "string" || !id.trim() || id !== id.trim())
        throw new Error("defineModel requires a model ID.");
    if (typeof authKey !== "string")
        throw new Error("defineModel requires an authKey.");
    assertAuthKey(authKey, "defineModel authKey");
    if (typeof auth?.getToken !== "function" || (auth.principalType !== undefined && auth.principalType !== "user")) {
        throw new Error("defineModel requires a user credential resolver.");
    }
    if (typeof create !== "function")
        throw new Error("defineModel requires a model factory.");
    return Object.freeze({ id, authKey, auth, create, [MODEL]: true });
}
export function credentialModels(definitions = []) {
    const models = new Map();
    for (const definition of definitions) {
        if (definition?.[MODEL] !== true)
            throw new Error("Use defineModel for modelCredentials.");
        if (models.has(definition.id))
            throw new Error("Duplicate model ID in modelCredentials.");
        models.set(definition.id, definition);
    }
    return models;
}
const nonblank = (value) => typeof value === "string" && value.trim() !== "";
export async function resolveModelCredential(definition, caller, wrap) {
    if (caller?.principalType !== "user" || !nonblank(caller.principalId) || !nonblank(caller.authenticator) ||
        (caller.issuer !== undefined && !nonblank(caller.issuer)) || (caller.subject !== undefined && !nonblank(caller.subject)) ||
        !caller.attributes || typeof caller.attributes !== "object" || Array.isArray(caller.attributes) ||
        !Object.values(caller.attributes).every(value => typeof value === "string" ||
            (Array.isArray(value) && value.every(item => typeof item === "string")))) {
        throw ApplicationFailure.nonRetryable("This model requires an authenticated user.", "ModelPrincipalRequired");
    }
    try {
        const credential = await definition.auth.getToken({
            caller,
            principal: { type: "user", id: caller.principalId, issuer: caller.issuer ?? caller.authenticator, attributes: caller.attributes },
            connection: { url: "" },
            authKey: definition.authKey,
            modelId: definition.id,
        });
        if (!nonblank(credential?.token) || (credential.expiresAt !== undefined &&
            (!Number.isFinite(credential.expiresAt) || credential.expiresAt <= Date.now())))
            throw new Error();
        const secret = JSON.stringify(credential.token).slice(1, -1);
        const model = definition.create(credential);
        if (typeof model?.doGenerate !== "function" || typeof model.doStream !== "function")
            throw new Error();
        return {
            model: wrap(model),
            check(json) {
                if (json.includes(secret))
                    throw new Error();
            },
        };
    }
    catch {
        throw ApplicationFailure.nonRetryable("Could not authorize this model for the caller.", "ModelCredentialFailed");
    }
}
