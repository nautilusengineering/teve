import { assertAuthKey, normalizeAuthorizationSpec, sanitizeScopeSegment } from "./vendor/eve/shared/validate-authorization.js";
const MODEL = Symbol.for("teve.model-definition");
export function defineModel(definition) {
    if (typeof definition.id !== "string" || definition.id.trim() === "") {
        throw new Error('defineModel: The "id" field must be a non-empty string.');
    }
    if (typeof definition.create !== "function") {
        throw new Error('defineModel: The "create" field must be a function of the credential.');
    }
    const auth = normalizeAuthorizationSpec(definition.auth, "defineModel:", "auth");
    const authKey = definition.authKey === undefined
        ? undefined : assertAuthKey(definition.authKey, 'defineModel: The "authKey" field');
    if (authKey === undefined && auth.vercelConnect === undefined) {
        throw new Error('defineModel: Set "authKey" to key the credential: "auth" has no Vercel Connect connector.');
    }
    const model = { id: definition.id, auth, ...(authKey !== undefined && { authKey }), create: definition.create };
    Object.defineProperty(model, MODEL, { value: true });
    return model;
}
export function isDefinedModel(value) {
    return typeof value === "object" && value !== null && Reflect.get(value, MODEL) === true;
}
export function modelSignInName(definition) {
    return `eve__model__${definition.authKey ?? sanitizeScopeSegment(definition.auth.vercelConnect.connector)}`;
}
