const disposals = new WeakMap();
const poolings = new WeakMap();
export function withSandboxConnectionDisposal(connection, dispose, pooling) {
    let pending;
    disposals.set(connection, () => (pending ??= dispose()));
    if (pooling !== undefined) {
        poolings.set(connection, pooling);
    }
    return connection;
}
export function sandboxConnectionDisposal(connection) {
    return disposals.get(connection);
}
export function sandboxConnectionPooling(connection) {
    return poolings.get(connection);
}
