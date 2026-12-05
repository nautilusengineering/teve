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
export function withRecordedSandboxProvider(implementation, lookup) {
    recordedSandboxProviderLookups.set(implementation, lookup);
    return implementation;
}
export async function resolveRecordedSandboxProvider(provider, state, loadArtifact) {
    const lookup = recordedSandboxProviderLookups.get(provider.implementation);
    if (lookup === undefined)
        return { implementation: provider.implementation, state };
    return lookup(state, await loadArtifact());
}
export function recordedSandboxStopsIdle(provider, recorded) {
    if (recorded === null || recorded === undefined)
        return true;
    const lookup = recordedSandboxProviderLookups.get(provider.implementation);
    const resolved = lookup === undefined ? provider : lookup(recorded.state, undefined);
    return resolved === undefined || resolved.implementation.onSessionIdle !== undefined;
}
