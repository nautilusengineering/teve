import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { attachSessionStore, detachSessionStore, SessionStore, } from "../../session-store.js";
import { resolveEveAgentBaseUrl } from "../../agent-base-url.js";
/**
 * React hook that drives an eve session and projects its event stream into UI data.
 *
 * Returns the current snapshot (the conversation's `messages`, `agents`, and `view`, plus
 * `events`, `session`, `status`, and `error`) and the commands `prewarm`, `send`, `respond`,
 * `resume`, `cancel`, `newSession`, and `end`. Read lifecycle from `view` with selectors
 * from `eve/events`.
 *
 * Session-shaping options (`baseUrl`, `session`, `initialEvents`,
 * `initialSession`, `auth`, `headers`, `optimistic`, `resume`) are read once
 * when the store is created; remount to change them. `prewarm` and lifecycle
 * callbacks (`onError`, `onEvent`, `onFinish`, `onSessionChange`, `prepareSend`)
 * and `followWhile` refresh on every render.
 */
export function useEveAgent(options = {}) {
    const storeRef = useRef(undefined);
    const followWhileRef = useRef(options.followWhile);
    followWhileRef.current = options.followWhile;
    const mountedRef = useRef(false);
    const resumeOnMountRef = useRef(options.resume ?? false);
    const [autoResumePending, setAutoResumePending] = useState(resumeOnMountRef.current);
    const [prewarmResetGeneration, setPrewarmResetGeneration] = useState(0);
    const shouldPrewarm = options.prewarm ?? false;
    if (!storeRef.current) {
        if (resumeOnMountRef.current &&
            options.initialSession === undefined &&
            options.session === undefined) {
            throw new Error("useEveAgent({ resume: true }) requires initialSession or session.");
        }
        storeRef.current = new SessionStore({
            auth: options.auth,
            operationId: options.operationId,
            headers: options.headers,
            baseUrl: resolveEveAgentBaseUrl({ agent: options.agent, baseUrl: options.baseUrl }),
            initialEvents: options.initialEvents,
            initialSession: options.initialSession,
            optimistic: options.optimistic,
            followAgents: options.followAgents,
            followWhile: (view) => followWhileRef.current?.(view) ?? true,
            session: options.session,
        });
    }
    const store = storeRef.current;
    store.setCallbacks({
        onData: options.onData,
        onError: options.onError,
        onEvent: options.onEvent,
        onFinish: options.onFinish,
        onSessionChange: options.onSessionChange,
        prepareSend: options.prepareSend,
    });
    const subscribe = useCallback((onStoreChange) => store.subscribe(onStoreChange), [store]);
    const snapshot = useSyncExternalStore(subscribe, () => store.snapshot, () => store.snapshot);
    useEffect(() => {
        mountedRef.current = true;
        const timeout = setTimeout(() => attachSessionStore(store), 0);
        return () => {
            mountedRef.current = false;
            clearTimeout(timeout);
            queueMicrotask(() => {
                if (!mountedRef.current)
                    detachSessionStore(store);
            });
        };
    }, [store]);
    useEffect(() => {
        if (!shouldPrewarm)
            return;
        const timeout = setTimeout(() => void store.prewarm().catch(() => { }), 0);
        return () => clearTimeout(timeout);
    }, [prewarmResetGeneration, shouldPrewarm, store]);
    useEffect(() => {
        if (!resumeOnMountRef.current)
            return;
        let active = true;
        const finish = () => {
            if (active)
                setAutoResumePending(false);
        };
        const timeout = setTimeout(() => {
            if (resumeOnMountRef.current)
                void store.resume().then(finish, finish);
        }, 0);
        return () => {
            active = false;
            clearTimeout(timeout);
        };
    }, [store]);
    const cancel = useCallback(() => store.cancel(), [store]);
    const end = useCallback(() => store.end(), [store]);
    const clear = useCallback(() => store.clear(), [store]);
    const compact = useCallback(() => store.compact(), [store]);
    const newSession = useCallback(() => {
        resumeOnMountRef.current = false;
        setAutoResumePending(false);
        store.newSession();
        setPrewarmResetGeneration((generation) => generation + 1);
    }, [store]);
    const replaceSession = useCallback((nextSnapshot, replaceOptions) => {
        const previous = store.snapshot;
        const result = store.replaceSession(nextSnapshot, replaceOptions);
        if (store.snapshot !== previous) {
            resumeOnMountRef.current = false;
            setAutoResumePending(false);
        }
        return result;
    }, [store]);
    const prewarm = useCallback(() => store.prewarm(), [store]);
    const resume = useCallback(() => store.resume(), [store]);
    const follow = useCallback((receipt) => store.follow(receipt), [store]);
    const send = useCallback((message, options) => {
        return store.send({ ...options, message });
    }, [store]);
    const respond = useCallback((answers, options) => store.send({ ...options, answers }), [store]);
    const visibleSnapshot = autoResumePending && snapshot.status === "idle"
        ? { ...snapshot, status: "resuming" }
        : snapshot;
    return useMemo(() => ({
        ...visibleSnapshot,
        cancel,
        clear,
        compact,
        newSession,
        replaceSession,
        prewarm,
        end,
        respond,
        resume,
        follow,
        send,
    }), [
        cancel,
        clear,
        compact,
        follow,
        newSession,
        replaceSession,
        prewarm,
        end,
        respond,
        resume,
        send,
        visibleSnapshot,
    ]);
}
