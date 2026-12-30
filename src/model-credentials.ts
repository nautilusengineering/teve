import { ApplicationFailure } from "@temporalio/common";
import type { SessionAuthContext } from "./channels/shims/channel.js";
import type { Model } from "./model-activity.js";
import type { TokenResult } from "./tools/auth.js";
import { assertAuthKey } from "./vendor/eve/shared/validate-authorization.js";

const MODEL = Symbol.for("teve.model-definition");

export interface ModelDefinition {
  readonly id: string;
  readonly authKey: string;
  readonly auth: {
    readonly principalType?: "user";
    getToken(request: {
      readonly caller: SessionAuthContext;
      readonly principal: { type: "user"; id: string; issuer: string; attributes: SessionAuthContext["attributes"] };
      readonly connection: { url: string };
      readonly authKey: string;
      readonly modelId: string;
    }): Promise<TokenResult>;
  };
  readonly create: (credential: TokenResult) => Model;
}

export type DefinedModel = ModelDefinition & { readonly [MODEL]: true };

export function defineModel({ id, authKey, auth, create }: ModelDefinition): DefinedModel {
  if (typeof id !== "string" || !id.trim() || id !== id.trim()) throw new Error("defineModel requires a model ID.");
  if (typeof authKey !== "string") throw new Error("defineModel requires an authKey.");
  assertAuthKey(authKey, "defineModel authKey");
  if (typeof auth?.getToken !== "function" || (auth.principalType !== undefined && auth.principalType !== "user")) {
    throw new Error("defineModel requires a user credential resolver.");
  }
  if (typeof create !== "function") throw new Error("defineModel requires a model factory.");
  return Object.freeze({ id, authKey, auth, create, [MODEL]: true as const });
}

export function credentialModels(definitions: readonly DefinedModel[] = []) {
  const models = new Map<string, DefinedModel>();
  for (const definition of definitions) {
    if (definition?.[MODEL] !== true) throw new Error("Use defineModel for modelCredentials.");
    if (models.has(definition.id)) throw new Error("Duplicate model ID in modelCredentials.");
    models.set(definition.id, definition);
  }
  return models;
}

const nonblank = (value: unknown) => typeof value === "string" && value.trim() !== "";

export async function resolveModelCredential(
  definition: DefinedModel,
  caller: SessionAuthContext | undefined,
  wrap: (model: Model) => Model,
): Promise<{ model: Model; check(json: string): void }> {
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
        (!Number.isFinite(credential.expiresAt) || credential.expiresAt <= Date.now()))) throw new Error();
    const secret = JSON.stringify(credential.token).slice(1, -1);
    const model = definition.create(credential);
    if (typeof model?.doGenerate !== "function" || typeof model.doStream !== "function") throw new Error();
    return {
      model: wrap(model),
      check(json: string) {
        if (json.includes(secret)) throw new Error();
      },
    };
  } catch {
    throw ApplicationFailure.nonRetryable("Could not authorize this model for the caller.", "ModelCredentialFailed");
  }
}
