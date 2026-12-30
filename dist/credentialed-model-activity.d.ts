import type { SessionAuthContext } from "./channels/shims/channel.js";
import type { CredentialModel, DefinedModel, ModelFailureCode } from "./model-credentials.js";
import { type Model, type ModelCall, type ModelResult } from "./model-activity.js";
import type { InlineAuthOutcome, InlineAuthPhase } from "./tool-auth-ref.js";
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
}
export interface CredentialedModelAttempt {
    result?: ModelResult;
    inlineAuth?: InlineAuthOutcome;
    failure?: {
        code: ModelFailureCode;
        message: string;
    };
}
export declare function callCredentialedModel(input: CredentialedModelCall, definition: DefinedModel, wrap: (model: CredentialModel) => Model, publicUrl: string | undefined): Promise<CredentialedModelAttempt>;
