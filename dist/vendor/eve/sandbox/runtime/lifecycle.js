const listeners = new Set();
export function onSandboxLifecycle(listener) {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}
export function emitSandboxLifecycle(event) {
    for (const listener of listeners) {
        listener(event);
    }
}
