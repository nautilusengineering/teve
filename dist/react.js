"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { clientToolDeclarations } from "./client-tool-schema.js";
import { createTeveHttpClient, } from "./http-client.js";
import { resolveEveAgentBaseUrl } from "./vendor/eve/client/agent-base-url.js";
import { useEveAgent } from "./vendor/eve/client/frameworks/react/use-eve-agent.js";
import { waitWithSignal } from "./vendor/eve/shared/wait-with-signal.js";
export * from "./vendor/eve/client/frameworks/react/use-eve-agent.js";
export { createToolClaim } from "./http-client.js";
/** Adds Teve's client tool operations to the eve session binding. */
export function useTeveAgent({ httpClient, ...options } = {}) {
    const [http] = useState(() => httpClient ?? createTeveHttpClient({
        baseUrl: resolveEveAgentBaseUrl({ agent: options.agent, baseUrl: options.baseUrl }),
        auth: options.auth, headers: options.headers,
    }));
    const sessionId = useRef(options.session?.id ?? options.initialSession?.sessionId);
    const opening = useRef(undefined);
    const lifetime = useRef(undefined);
    const replacing = useRef(false);
    const mounted = useRef(false);
    const resetLifetime = useCallback(() => {
        opening.current = undefined;
        const previous = lifetime.current;
        lifetime.current = undefined;
        previous?.abort();
    }, []);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            queueMicrotask(() => {
                if (!mounted.current)
                    resetLifetime();
            });
        };
    }, [resetLifetime]);
    const sessionSignal = useCallback((signal) => {
        lifetime.current ??= new AbortController();
        const { signal: session } = lifetime.current;
        return signal ? AbortSignal.any([session, signal]) : session;
    }, []);
    const agent = useEveAgent({
        ...options,
        onSessionChange(session) {
            sessionId.current = session?.sessionId;
            if (replacing.current || session === undefined) {
                replacing.current = false;
                resetLifetime();
            }
            options.onSessionChange?.(session);
        },
    });
    const { end, follow, newSession, prewarm, replaceSession: replace, resume } = agent;
    const replaceSession = useCallback((snapshot, options) => {
        replacing.current = true;
        try {
            return replace(snapshot, options);
        }
        finally {
            replacing.current = false;
        }
    }, [replace]);
    const currentSession = useCallback(() => {
        if (sessionId.current === undefined)
            throw new Error("Start a session first.");
        return sessionId.current;
    }, []);
    const pendingInteractions = useCallback((signal) => http.pendingInteractions(currentSession(), sessionSignal(signal)), [http, currentSession, sessionSignal]);
    const withdrawMessage = useCallback((deliveryId, signal) => http.withdrawMessage(currentSession(), deliveryId, sessionSignal(signal)), [http, currentSession, sessionSignal]);
    const claimTool = useCallback((interactionId, claim, signal) => http.claimTool(currentSession(), interactionId, claim, sessionSignal(signal)), [http, currentSession, sessionSignal]);
    const submitToolResult = useCallback(async (interactionId, claim, result, signal) => {
        const session = currentSession();
        const requestSignal = sessionSignal(signal);
        const receipt = await http.submitToolResult(session, interactionId, claim, result, requestSignal);
        requestSignal.throwIfAborted();
        if (sessionId.current === session)
            void resume().catch(() => undefined);
        return receipt;
    }, [http, currentSession, resume, sessionSignal]);
    const sendWithClientTools = useCallback(async (message, declarations, sendOptions) => {
        const validated = clientToolDeclarations(declarations);
        const signal = sessionSignal(sendOptions?.signal);
        while (opening.current !== undefined) {
            await waitWithSignal(opening.current.catch(() => undefined), signal);
            signal.throwIfAborted();
        }
        const submit = async (session) => {
            const receipt = await http.sendMessage(session, message, validated, { ...sendOptions, signal });
            signal.throwIfAborted();
            if (sessionId.current === receipt.sessionId)
                follow(receipt);
            return receipt;
        };
        if (sessionId.current !== undefined)
            return submit(sessionId.current);
        const first = (async () => {
            signal.throwIfAborted();
            await prewarm();
            signal.throwIfAborted();
            const session = currentSession();
            try {
                return await submit(session);
            }
            catch (cause) {
                const status = cause instanceof Error && "status" in cause ? cause.status : undefined;
                if (!signal.aborted && (status === 400 || status === 403 || status === 413) && sessionId.current === session) {
                    await end();
                    if (!signal.aborted && sessionId.current === session)
                        newSession();
                }
                throw cause;
            }
        })();
        opening.current = first;
        try {
            return await first;
        }
        finally {
            if (opening.current === first)
                opening.current = undefined;
        }
    }, [http, currentSession, end, follow, newSession, prewarm, sessionSignal]);
    const { send: sendOrdinary } = agent;
    const send = useCallback(async (message, sendOptions) => {
        while (opening.current !== undefined) {
            const signal = sessionSignal(sendOptions?.signal);
            await waitWithSignal(opening.current.catch(() => undefined), signal);
            signal.throwIfAborted();
        }
        return sendOrdinary(message, sendOptions);
    }, [sendOrdinary, sessionSignal]);
    return { ...agent, replaceSession, send, sendWithClientTools, withdrawMessage, pendingInteractions, claimTool, submitToolResult };
}
