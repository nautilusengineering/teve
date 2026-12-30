import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import { msToNumber } from "@temporalio/common/lib/time.js";
import { isObject } from "./vendor/eve/shared/guards.js";
import { readHttpStatus, walkErrorChain } from "./vendor/eve/shared/error-status.js";
import type { SessionAuthContext } from "./channels/shims/channel.js";
import type { ConnectionCaller } from "./connections/runtime.js";
import type { CredentialModel, DefinedModel, ModelFailureCode } from "./model-credentials.js";
import { createModelActivities, CredentialModelExpired, streamModel, type Model, type ModelActivityResult, type ModelCall, type ModelResult } from "./model-activity.js";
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
  statusCode?: number;
  errorClass?: string;
  retryAfterMs?: number;
  signInAccepted?: true;
}

function providerFailure(
  error: unknown, safeOutput: (output: unknown) => boolean, signInAccepted: true | undefined,
) {
  const details: CredentialedModelFailureDetails = signInAccepted ? { signInAccepted } : {};
  let nonRetryable = false;
  try {
    const status = readHttpStatus(error);
    if (status !== undefined && Number.isInteger(status) && status >= 100 && status <= 599) {
      details.statusCode = status;
    }
    for (const cause of walkErrorChain(error)) {
      if (!isObject(cause)) continue;
      const name = cause.name === "Error" && cause instanceof Error ? cause.constructor.name : cause.name;
      if (typeof name === "string" && /^[A-Za-z][A-Za-z0-9_.$]{0,79}$/u.test(name) && safeOutput(name)) {
        if (details.errorClass === undefined || details.errorClass === "Error" || details.errorClass === "ApplicationFailure") {
          details.errorClass = name;
        }
      }
      if (cause instanceof ApplicationFailure) {
        nonRetryable ||= cause.nonRetryable === true;
        if (cause.nextRetryDelay !== undefined && cause.nextRetryDelay !== null) {
          const delay = msToNumber(cause.nextRetryDelay);
          if (Number.isSafeInteger(delay) && delay >= 0) details.retryAfterMs ??= delay;
        }
      }
      const headers = cause.responseHeaders ?? (isObject(cause.response) ? cause.response.headers : undefined);
      const retryAfter = headers instanceof Headers ? headers.get("retry-after")
        : isObject(headers) ? Object.entries(headers).find(([key]) => key.toLowerCase() === "retry-after")?.[1]
        : undefined;
      if (typeof retryAfter === "string" && retryAfter.trim() !== "") {
        const numeric = Number(retryAfter);
        const delay = Number.isFinite(numeric) ? Math.ceil(numeric * 1000) : Math.max(0, Date.parse(retryAfter) - Date.now());
        if (Number.isSafeInteger(delay) && delay >= 0) details.retryAfterMs ??= delay;
      }
    }
  } catch {
  }
  return ApplicationFailure.create({
    type: "MODEL_CALL_FAILED",
    message: "The credentialed model call failed.",
    nonRetryable,
    details: [details],
    ...(details.retryAfterMs !== undefined && { nextRetryDelay: Math.max(1, details.retryAfterMs) }),
  });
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
    if (input.counted !== undefined) {
      const activities = createModelActivities({ languageModel: () => model }, {
        safeOutput: authorization.safeOutput,
        pendingSecretSuffix: authorization.pendingSecretSuffix,
        restart: input.retry?.restart,
      });
      const args = { modelId: input.modelId, options, ...input.counted };
      return topic === undefined
        ? await activities.invokeModel(args)
        : await activities.invokeModelStreaming({ ...args, streamingTopic: topic });
    }
    if (topic !== undefined) return await streamModel(() => model, options, topic, {
      safeOutput: authorization.safeOutput,
      pendingSecretSuffix: authorization.pendingSecretSuffix,
      restart: input.retry?.restart,
    });
    const { content, structuredOutputText, finishReason, usage, warnings, providerMetadata, response } = await model.doGenerate(options);
    const result = {
      content, structuredOutputText, finishReason, usage, warnings, providerMetadata,
      ...(response && { response: { id: response.id, timestamp: response.timestamp, modelId: response.modelId } }),
    };
    if (!authorization.safeOutput(result)) {
      throw ApplicationFailure.nonRetryable("Unsafe credentialed model output.", "UnsafeModelOutput");
    }
    return result;
  };
  const retries = context.info.attempt > 1 ? context.info.attempt - 1 : undefined;
  try {
    if (input.phase?.type === "start") {
      await authorization.getToken(auth);
      throw new Error();
    }
    if (input.retry?.renewed && !input.retry.afterSignIn && input.phase === undefined && context.info.attempt === 1 && (input.counted === undefined || input.retry.restart)) {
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
      if (input.retry !== undefined) return {
        renew: true, retries, ...(error instanceof CredentialModelExpired && { retryState: error.state }),
      };
      await authorization.forget(auth);
      try {
        result = await call();
      } catch (retryError) {
        cancellationSignal.throwIfAborted();
        if (state.code !== "MODEL_CALL_FAILED" || readHttpStatus(retryError) !== 401) throw retryError;
        state.code = "MODEL_AUTHORIZATION_FAILED";
        if (input.interactive && supportsInteractiveAuthorization(auth)) authorization.requireAuth(auth);
        await authorization.forget(auth);
        throw retryError;
      }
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
    if (state.code === "MODEL_CALL_FAILED" && input.retry !== undefined) {
      if (input.counted !== undefined && error instanceof ApplicationFailure && readRetryDetails(error.details) !== undefined) {
        if (!inlineAuth?.signedIn?.ok) throw error;
        throw ApplicationFailure.create({
          message: error.message, type: error.type ?? undefined, nonRetryable: error.nonRetryable ?? undefined,
          nextRetryDelay: error.nextRetryDelay ?? undefined,
          details: [...error.details!, { signInAccepted: true }],
        });
      }
      throw providerFailure(error, authorization.safeOutput, inlineAuth?.signedIn?.ok ? true : undefined);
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
