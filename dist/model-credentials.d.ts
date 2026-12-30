import type { LanguageModel } from "ai";
import type { AuthorizationDefinition, TokenResult } from "./vendor/eve/shared/connection-types.js";
declare const MODEL: unique symbol;
export type CredentialModel = Exclude<LanguageModel, string>;
export interface ModelDefinition {
    readonly id: string;
    readonly auth: AuthorizationDefinition;
    readonly authKey?: string;
    readonly create: (credential: TokenResult) => CredentialModel;
}
export type DefinedModel = ModelDefinition & {
    readonly [MODEL]: true;
};
export declare function defineModel(definition: ModelDefinition): DefinedModel;
export declare function isDefinedModel(value: unknown): value is DefinedModel;
export declare function modelSignInName(definition: DefinedModel): string;
export type ModelFailureCode = "MODEL_AUTHORIZATION_FAILED" | "MODEL_CREDENTIAL_FAILED" | "MODEL_CREATE_FAILED" | "MODEL_CALL_FAILED";
export {};
