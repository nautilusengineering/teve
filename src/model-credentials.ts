import type { LanguageModel } from "ai";
import type { AuthorizationDefinition, TokenResult } from "./vendor/eve/shared/connection-types.js";
import { assertAuthKey, normalizeAuthorizationSpec, sanitizeScopeSegment } from "./vendor/eve/shared/validate-authorization.js";

const MODEL = Symbol.for("teve.model-definition");

export type CredentialModel = Exclude<LanguageModel, string>;

export interface ModelDefinition {
  readonly id: string;
  readonly auth: AuthorizationDefinition;
  readonly authKey?: string;
  readonly create: (credential: TokenResult) => CredentialModel;
}

export type DefinedModel = ModelDefinition & { readonly [MODEL]: true };

export function defineModel(definition: ModelDefinition): DefinedModel {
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
  return model as DefinedModel;
}

export function isDefinedModel(value: unknown): value is DefinedModel {
  return typeof value === "object" && value !== null && Reflect.get(value, MODEL) === true;
}

export function modelSignInName(definition: DefinedModel): string {
  return `eve__model__${definition.authKey ?? sanitizeScopeSegment(definition.auth.vercelConnect!.connector)}`;
}

export type ModelFailureCode =
  | "MODEL_AUTHORIZATION_FAILED"
  | "MODEL_CREDENTIAL_FAILED"
  | "MODEL_CREATE_FAILED"
  | "MODEL_CALL_FAILED";
