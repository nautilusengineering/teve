export function clearSandboxRunning(state) {
    return state?.running === undefined ? state : { session: state.session };
}
export function markSandboxRunning(session, idleTimeoutMs) {
    if (idleTimeoutMs === undefined)
        return session;
    return {
        ...session,
        sandboxState: { session: session.sandboxState?.session ?? null, running: { idleTimeoutMs } },
    };
}
export function isRetiredSandboxSessionState(state) {
    return state.providerName === undefined || state.providerName === "microsandbox";
}
const adopters = new WeakMap();
export function withAdoptedSandboxSessionStates(implementation, adopt) {
    adopters.set(implementation, adopt);
    return implementation;
}
export function resolvePersistedSandboxSessionState(state, provider) {
    if (state === null || state === undefined || isRetiredSandboxSessionState(state))
        return null;
    if (provider === undefined || state.providerName === provider.providerName)
        return state;
    const adopted = adopters.get(provider.implementation)?.(state);
    return adopted === undefined
        ? state
        : {
            ...state,
            providerName: provider.providerName,
            state: adopted,
            stateProtocolVersion: provider.stateProtocolVersion,
        };
}
const recordedSandboxProviderLookups = new WeakMap();
export function withRecordedSandboxProvider(implementation, lookup, stopsIdle) {
    recordedSandboxProviderLookups.set(implementation, { lookup, stopsIdle });
    return implementation;
}
export async function resolveRecordedSandboxProvider(provider, state, loadArtifact) {
    const entry = recordedSandboxProviderLookups.get(provider.implementation);
    if (entry === undefined)
        return { implementation: provider.implementation, state };
    return await entry.lookup(state, await loadArtifact());
}
export function recordedSandboxStopsIdle(provider, recorded) {
    if (recorded === null || recorded === undefined)
        return true;
    const entry = recordedSandboxProviderLookups.get(provider.implementation);
    return entry === undefined
        ? provider.implementation.onSessionIdle !== undefined
        : entry.stopsIdle(recorded.state);
}
