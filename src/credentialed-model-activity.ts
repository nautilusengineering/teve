import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import { readHttpStatus } from "./vendor/eve/shared/error-status.js";
import type { SessionAuthContext } from "./channels/shims/channel.js";
import type { ConnectionCaller } from "./connections/runtime.js";
import type { CredentialModel, DefinedModel, ModelFailureCode } from "./model-credentials.js";
import { createModelActivities, CredentialModelExpired, type Model, type ModelActivityResult, type ModelCall } from "./model-activity.js";
import type { InlineAuthOutcome, InlineAuthPhase } from "./tool-auth-ref.js";
import { inlineToolAuthorization, ModelAuthorizationUnavailable, PauseForAuthorization } from "./tools/inline-auth.js";
import { readRetryDetails, type ModelAdjustment, type ModelRetryState } from "./model-retry.js";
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
  counted?: { retryState?: ModelRetryState; adjustment?: ModelAdjustment; allowEmptyStop?: boolean };
  retry?: { renewed?: true; afterSignIn?: true; restart?: true };
}

export interface CredentialedModelAttempt {
  result?: ModelActivityResult;
  retryState?: ModelRetryState;
  inlineAuth?: InlineAuthOutcome;
  failure?: { code: ModelFailureCode; message: string };
  retries?: number;
  renew?: true;
}

export interface CredentialedModelFailureDetails {
  signInAccepted?: true;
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
    const activities = createModelActivities({ languageModel: () => model }, {
      safeOutput: authorization.safeOutput,
      pendingSecretSuffix: authorization.pendingSecretSuffix,
      restart: input.retry?.restart,
    });
    const args = { modelId: input.modelId, options, ...input.counted };
    return topic === undefined
      ? await activities.invokeModel(args)
      : await activities.invokeModelStreaming({ ...args, streamingTopic: topic });
  };
  const retries = context.info.attempt > 1 ? context.info.attempt - 1 : undefined;
  try {
    if (input.phase?.type === "start") {
      await authorization.getToken(auth);
      throw new Error();
    }
    if (input.retry?.renewed && !input.retry.afterSignIn && input.phase === undefined && context.info.attempt === 1 && input.retry.restart) {
      await authorization.forget(auth);
    }
    let result: ModelActivityResult;
    try {
      result = await call();
    } catch (error) {
      cancellationSignal.throwIfAborted();
      if (state.code !== "MODEL_CALL_FAILED" || !(error instanceof CredentialModelExpired) && readHttpStatus(error) !== 401) throw error;
      if (input.phase?.type === "resume" || input.retry?.afterSignIn) {
        await authorization.forget(auth);
        state.code = "MODEL_AUTHORIZATION_FAILED";
        throw error;
      }
      if (input.retry?.renewed) {
        state.code = "MODEL_AUTHORIZATION_FAILED";
        if (input.interactive && supportsInteractiveAuthorization(auth)) authorization.requireAuth(auth);
        await authorization.forget(auth);
        throw error;
      }
      return {
        renew: true, retries, ...(error instanceof CredentialModelExpired && { retryState: error.state }),
      };
    }
    return { result, retries, ...(await authorization.interrupted()) };
  } catch (error) {
    cancellationSignal.throwIfAborted();
    const { inlineAuth, error: terminal } = await authorization.interrupted();
    if (error instanceof PauseForAuthorization && terminal === undefined) return { inlineAuth, retries };
    if (isConnectionAuthorizationFailedError(error) || error instanceof ModelAuthorizationUnavailable ||
        inlineAuth?.signedIn?.reason === SIGN_IN_DECLINED) {
      state.code = "MODEL_AUTHORIZATION_FAILED";
    }
    if (state.code === "MODEL_CALL_FAILED") {
      if (error instanceof ApplicationFailure && readRetryDetails(error.details) !== undefined) {
        if (!inlineAuth?.signedIn?.ok) throw error;
        throw ApplicationFailure.create({
          message: error.message, type: error.type ?? undefined, nonRetryable: error.nonRetryable ?? undefined,
          nextRetryDelay: error.nextRetryDelay ?? undefined,
          details: [...error.details!, { signInAccepted: true }],
        });
      }
      throw ApplicationFailure.create({
        type: "MODEL_CALL_FAILED", message: "The credentialed model call failed.",
        nonRetryable: error instanceof ApplicationFailure && error.nonRetryable === true,
        ...(inlineAuth?.signedIn?.ok && { details: [{ signInAccepted: true } satisfies CredentialedModelFailureDetails] }),
      });
    }
    const message = {
      MODEL_CREDENTIAL_FAILED: `teve couldn't get the ${label} credential.`,
      MODEL_CREATE_FAILED: `teve couldn't build the model from the ${label} credential.`,
      MODEL_AUTHORIZATION_FAILED: inlineAuth?.signedIn?.reason === SIGN_IN_DECLINED
        ? `The ${label} sign-in ended without a credential.`
        : input.turn.schedule !== undefined && error instanceof ModelAuthorizationUnavailable
          ? `A scheduled turn can't ask for the ${label} sign-in.`
          : `The turn got no usable ${label} credential.`,
    }[state.code];
    return { failure: { code: state.code, message }, ...(inlineAuth !== undefined && { inlineAuth }) };
  }
}
