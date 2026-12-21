"use client";

import { useCallback, useRef, useState } from "react";
import { clientToolDeclarations } from "./client-tool-schema.js";
import {
  createTeveHttpClient, type ClientToolDeclaration, type ClientToolMessageOptions, type ClientToolResult, type TeveHttpClient,
} from "./http-client.js";
import { resolveEveAgentBaseUrl } from "./vendor/eve/client/agent-base-url.js";
import { useEveAgent, type UseEveAgentOptions } from "./vendor/eve/client/frameworks/react/use-eve-agent.js";
import type { SendTurnOptions } from "./vendor/eve/client/types.js";
import type { MessageContent } from "./vendor/eve/shared/message-content.js";

export * from "./vendor/eve/client/frameworks/react/use-eve-agent.js";
export { createToolClaim } from "./http-client.js";

export interface UseTeveAgentOptions extends UseEveAgentOptions {
  /** Supply the matching HTTP client when attaching a ClientSession with its own transport configuration. */
  httpClient?: TeveHttpClient;
}

/** Adds Teve's client tool operations to the eve session binding. */
export function useTeveAgent({ httpClient, ...options }: UseTeveAgentOptions = {}) {
  const [http] = useState(() => httpClient ?? createTeveHttpClient({
    baseUrl: resolveEveAgentBaseUrl({ agent: options.agent, baseUrl: options.baseUrl }),
    auth: options.auth, headers: options.headers,
  }));
  const sessionId = useRef(options.session?.id ?? options.initialSession?.sessionId);
  const agent = useEveAgent({
    ...options,
    onSessionChange(session) {
      sessionId.current = session?.sessionId;
      options.onSessionChange?.(session);
    },
  });
  const { end, follow, newSession, prewarm, resume } = agent;
  const opening = useRef<Promise<Awaited<ReturnType<TeveHttpClient["sendMessage"]>>>>(undefined);

  const currentSession = useCallback(() => {
    if (sessionId.current === undefined) throw new Error("Start a session first.");
    return sessionId.current;
  }, []);
  const pendingInteractions = useCallback((signal?: AbortSignal) =>
    http.pendingInteractions(currentSession(), signal), [http, currentSession]);
  const withdrawMessage = useCallback((deliveryId: string, signal?: AbortSignal) =>
    http.withdrawMessage(currentSession(), deliveryId, signal), [http, currentSession]);
  const claimTool = useCallback((interactionId: string, claim: string, signal?: AbortSignal) =>
    http.claimTool(currentSession(), interactionId, claim, signal), [http, currentSession]);
  const submitToolResult = useCallback(async (interactionId: string, claim: string, result: ClientToolResult, signal?: AbortSignal) => {
    const session = currentSession();
    const receipt = await http.submitToolResult(session, interactionId, claim, result, signal);
    if (sessionId.current === session) void resume().catch(() => undefined);
    return receipt;
  }, [http, currentSession, resume]);
  const sendWithClientTools = useCallback(async (
    message: MessageContent, declarations: readonly ClientToolDeclaration[], sendOptions?: ClientToolMessageOptions,
  ) => {
    const validated = clientToolDeclarations(declarations);
    while (opening.current !== undefined) await opening.current.catch(() => undefined);
    const submit = async (session: string) => {
      const receipt = await http.sendMessage(session, message, validated, sendOptions);
      if (sessionId.current === receipt.sessionId) follow(receipt);
      return receipt;
    };
    if (sessionId.current !== undefined) return submit(sessionId.current);

    const first = (async () => {
      sendOptions?.signal?.throwIfAborted();
      await prewarm();
      const session = currentSession();
      try {
        return await submit(session);
      } catch (cause) {
        const status = cause instanceof Error && "status" in cause ? cause.status : undefined;
        if ((status === 400 || status === 403 || status === 413) && sessionId.current === session) {
          await end();
          if (sessionId.current === session) newSession();
        }
        throw cause;
      }
    })();
    opening.current = first;
    try {
      return await first;
    } finally {
      if (opening.current === first) opening.current = undefined;
    }
  }, [http, currentSession, end, follow, newSession, prewarm]);

  const { send: sendOrdinary } = agent;
  const send = useCallback(async <TOutput = unknown>(message: MessageContent, sendOptions?: SendTurnOptions<TOutput>) => {
    while (opening.current !== undefined) await opening.current.catch(() => undefined);
    return sendOrdinary<TOutput>(message, sendOptions);
  }, [sendOrdinary]);
  return { ...agent, send, sendWithClientTools, withdrawMessage, pendingInteractions, claimTool, submitToolResult };
}
