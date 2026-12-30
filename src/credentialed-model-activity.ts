import { Context } from "@temporalio/activity";
import type { SessionAuthContext } from "./channels/shims/channel.js";
import type { ConnectionCaller } from "./connections/runtime.js";
import type { CredentialModel, DefinedModel, ModelFailureCode } from "./model-credentials.js";
import { streamModel, type Model, type ModelCall, type ModelResult } from "./model-activity.js";
import type { InlineAuthOutcome, InlineAuthPhase } from "./tool-auth-ref.js";
import { inlineToolAuthorization, ModelAuthorizationUnavailable, PauseForAuthorization } from "./tools/inline-auth.js";
import type { AgentManifest, TurnRef } from "./types.js";
import { supportsInteractiveAuthorization } from "./vendor/eve/shared/connection-types.js";
import { SIGN_IN_DECLINED } from "./connections/shims/eve.js";
import { isConnectionAuthorizationFailedError } from "./vendor/eve/connections/errors.js";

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
  modelCall?: { options: ModelCall; streamingTopic?: string };
  phase?: InlineAuthPhase;
}

export interface CredentialedModelAttempt {
  result?: ModelResult;
  inlineAuth?: InlineAuthOutcome;
  failure?: { code: ModelFailureCode; message: string };
}

function rejectsCredential(error: unknown) {
  for (let depth = 0; depth < 8 && typeof error === "object" && error !== null; depth++) {
    if (Reflect.get(error, "statusCode") === 401 || Reflect.get(error, "status") === 401) return true;
    error = Reflect.get(error, "cause");
  }
  return false;
}

function validCaller(caller: SessionAuthContext | null) {
  const nonblank = (value: unknown) => typeof value === "string" && value.trim() !== "";
  return caller?.principalType === "user" && nonblank(caller.principalId) && nonblank(caller.authenticator) &&
    (caller.issuer === undefined || nonblank(caller.issuer)) && (caller.subject === undefined || nonblank(caller.subject)) &&
    caller.attributes && typeof caller.attributes === "object" && !Array.isArray(caller.attributes) &&
    Object.values(caller.attributes).every(value => typeof value === "string" ||
      (Array.isArray(value) && value.every(item => typeof item === "string")));
}

export async function callCredentialedModel(
  input: CredentialedModelCall,
  definition: DefinedModel,
  wrap: (model: CredentialModel) => Model,
  publicUrl: string | undefined,
): Promise<CredentialedModelAttempt> {
  const context = Context.current();
  const { cancellationSignal } = context;
  const { auth, create } = definition;
  const label = auth.displayName ?? definition.id;
  if (auth.principalType === "user") {
    if (!validCaller(input.caller)) return { failure: {
      code: "MODEL_AUTHORIZATION_FAILED", message: `The ${label} credential needs a signed-in user.`,
    } };
    if (input.steered) return { failure: {
      code: "MODEL_AUTHORIZATION_FAILED", message: `Another person's message joined this turn. Start a new turn to use the ${label} credential.`,
    } };
  }
  const caller: ConnectionCaller = {
    sessionId: context.info.workflowExecution?.workflowId ?? "",
    turnId: input.turn.id,
    auth: input.caller,
  };
  const authorization = inlineToolAuthorization({
    agent: input.agent, tool: input.modelId, callId: input.callId, revision: input.credential.revision,
    modelScope: input.credential.name, caller, publicUrl, interactive: input.interactive === true,
    claude: false, phase: input.phase,
  });
  const state: { code: ModelFailureCode } = { code: "MODEL_CREDENTIAL_FAILED" };
  const call = async () => {
    state.code = "MODEL_CREDENTIAL_FAILED";
    const credential = await authorization.getToken(auth);
    cancellationSignal.throwIfAborted();
    state.code = "MODEL_CREATE_FAILED";
    const created = create(credential);
    if (!["v2", "v3", "v4"].includes(created?.specificationVersion) ||
        typeof created.provider !== "string" || typeof created.modelId !== "string" ||
        typeof created.doGenerate !== "function" || typeof created.doStream !== "function") throw new Error();
    const model = wrap(created);
    state.code = "MODEL_CALL_FAILED";
    const options = { ...input.modelCall!.options, abortSignal: cancellationSignal };
    const topic = input.modelCall!.streamingTopic;
    if (topic !== undefined) return await streamModel(() => model, options, topic, authorization.safeOutput);
    const { content, structuredOutputText, finishReason, usage, warnings, providerMetadata, response } = await model.doGenerate(options);
    const result = {
      content, structuredOutputText, finishReason, usage, warnings, providerMetadata,
      ...(response && { response: { id: response.id, timestamp: response.timestamp, modelId: response.modelId } }),
    };
    if (!authorization.safeOutput(result)) throw new Error();
    return result;
  };
  try {
    if (input.phase?.type === "start") {
      await authorization.getToken(auth);
      throw new Error();
    }
    let result: ModelResult;
    try {
      result = await call();
    } catch (error) {
      cancellationSignal.throwIfAborted();
      if (state.code !== "MODEL_CALL_FAILED" || !rejectsCredential(error)) throw error;
      await authorization.forget(auth);
      if (input.phase?.type === "resume") {
        state.code = "MODEL_AUTHORIZATION_FAILED";
        throw error;
      }
      try {
        result = await call();
      } catch (retryError) {
        cancellationSignal.throwIfAborted();
        if (state.code !== "MODEL_CALL_FAILED" || !rejectsCredential(retryError)) throw retryError;
        state.code = "MODEL_AUTHORIZATION_FAILED";
        if (input.interactive && supportsInteractiveAuthorization(auth)) authorization.requireAuth(auth);
        await authorization.forget(auth);
        throw retryError;
      }
    }
    return { result, ...(await authorization.interrupted()) };
  } catch (error) {
    cancellationSignal.throwIfAborted();
    const { inlineAuth, error: terminal } = await authorization.interrupted();
    if (error instanceof PauseForAuthorization && terminal === undefined) return { inlineAuth };
    if (isConnectionAuthorizationFailedError(error) || error instanceof ModelAuthorizationUnavailable ||
        inlineAuth?.signedIn?.reason === SIGN_IN_DECLINED) {
      state.code = "MODEL_AUTHORIZATION_FAILED";
    }
    const message = {
      MODEL_CREDENTIAL_FAILED: `teve couldn't get the ${label} credential.`,
      MODEL_CREATE_FAILED: `teve couldn't build the model from the ${label} credential.`,
      MODEL_CALL_FAILED: "The credentialed model call failed.",
      MODEL_AUTHORIZATION_FAILED: inlineAuth?.signedIn?.reason === SIGN_IN_DECLINED
        ? `The ${label} sign-in ended without a credential.`
        : input.turn.schedule !== undefined && error instanceof ModelAuthorizationUnavailable
          ? `A scheduled turn can't ask for the ${label} sign-in.`
          : `The turn got no usable ${label} credential.`,
    }[state.code];
    return { failure: { code: state.code, message }, ...(inlineAuth !== undefined && { inlineAuth }) };
  }
}
