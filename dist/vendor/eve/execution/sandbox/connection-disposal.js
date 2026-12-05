const disposals = new WeakMap();
export function withSandboxConnectionDisposal(connection, dispose) {
    let pending;
    disposals.set(connection, () => (pending ??= dispose()));
    return connection;
}
export function sandboxConnectionDisposal(connection) {
    return disposals.get(connection);
}
