import type { SessionAuthContext } from "./channels/shims/channel.js";
import type { Model } from "./model-activity.js";
import type { TokenResult } from "./tools/auth.js";
declare const MODEL: unique symbol;
export interface ModelDefinition {
    readonly id: string;
    readonly authKey: string;
    readonly auth: {
        readonly principalType?: "user";
        getToken(request: {
            readonly caller: SessionAuthContext;
            readonly principal: {
                type: "user";
                id: string;
                issuer: string;
                attributes: SessionAuthContext["attributes"];
            };
            readonly connection: {
                url: string;
            };
            readonly authKey: string;
            readonly modelId: string;
        }): Promise<TokenResult>;
    };
    readonly create: (credential: TokenResult) => Model;
}
export type DefinedModel = ModelDefinition & {
    readonly [MODEL]: true;
};
export declare function defineModel({ id, authKey, auth, create }: ModelDefinition): DefinedModel;
export declare function credentialModels(definitions?: readonly DefinedModel[]): Map<string, DefinedModel>;
export declare function resolveModelCredential(definition: DefinedModel, caller: SessionAuthContext | undefined, wrap: (model: Model) => Model): Promise<{
    model: Model;
    check(json: string): void;
}>;
export {};
