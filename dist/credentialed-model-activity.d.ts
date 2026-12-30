import type { SessionAuthContext } from "./channels/shims/channel.js";
import type { CredentialModel, DefinedModel, ModelFailureCode } from "./model-credentials.js";
import { type Model, type ModelActivityResult, type ModelCall } from "./model-activity.js";
import type { InlineAuthOutcome, InlineAuthPhase } from "./tool-auth-ref.js";
import { type ModelAdjustment, type ModelRetryState } from "./model-retry.js";
import type { AgentManifest, TurnRef } from "./types.js";
export interface CredentialedModelCall {
    agent: string;
    modelId: string;
    credential: NonNullable<AgentManifest["modelCredential"]>;
    turn: TurnRef;
    snapshot: string;
    callId: string;
    caller: SessionAuthContext | null;
    steered?: true;
    interactive?: true;
    modelCall?: {
        options: ModelCall;
        streamingTopic?: string;
    };
    phase?: InlineAuthPhase;
    counted?: {
        retryState?: ModelRetryState;
        adjustment?: ModelAdjustment;
        allowEmptyStop?: boolean;
    };
    retry?: {
        renewed?: true;
        afterSignIn?: true;
        restart?: true;
    };
}
export interface CredentialedModelAttempt {
    result?: ModelActivityResult;
    retryState?: ModelRetryState;
    inlineAuth?: InlineAuthOutcome;
    failure?: {
        code: ModelFailureCode;
        message: string;
    };
    retries?: number;
    renew?: true;
}
export interface CredentialedModelFailureDetails {
    statusCode?: number;
    errorClass?: string;
    retryAfterMs?: number;
    signInAccepted?: true;
}
export declare function callCredentialedModel(input: CredentialedModelCall, definition: DefinedModel, wrap: (model: CredentialModel) => Model, publicUrl: string | undefined): Promise<CredentialedModelAttempt>;
