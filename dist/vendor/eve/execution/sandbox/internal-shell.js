const connectionFastPaths = new WeakMap();
const sessionFastPaths = new WeakMap();
export function withConnectionFastPaths(connection, paths) {
    connectionFastPaths.set(connection, paths);
    return connection;
}
export function getConnectionFastPaths(connection) {
    return connectionFastPaths.get(connection);
}
export function withSessionFastPaths(session, paths) {
    sessionFastPaths.set(session, paths);
    return session;
}
export function getSessionJobsRoot(sandbox) {
    return sessionFastPaths.get(sandbox)?.jobsRoot;
}
export function getSessionSkillsRoot(sandbox) {
    return sessionFastPaths.get(sandbox)?.skillsRoot;
}
export function forwardSessionFastPaths(source, target, wrapSignal) {
    const paths = sessionFastPaths.get(source);
    if (paths === undefined)
        return target;
    if (wrapSignal === undefined) {
        sessionFastPaths.set(target, paths);
        return target;
    }
    const { jobsRoot, runFast, skillsRoot, spawnBounded } = paths;
    sessionFastPaths.set(target, {
        ...(jobsRoot !== undefined && { jobsRoot }),
        ...(runFast !== undefined && {
            runFast: (options) => runFast({ ...options, signal: wrapSignal(options.signal) }),
        }),
        ...(skillsRoot !== undefined && { skillsRoot }),
        ...(spawnBounded !== undefined && {
            spawnBounded: (options) => spawnBounded({ ...options, signal: wrapSignal(options.signal) }),
        }),
    });
    return target;
}
export async function runInternalCommand(sandbox, options) {
    const runner = sessionFastPaths.get(sandbox)?.runFast;
    if (runner !== undefined) {
        return await runner(options);
    }
    const { maxOutputBytes: _maxOutputBytes, ...runOptions } = options;
    return await sandbox.run(runOptions);
}
export async function spawnBoundedCommand(sandbox, options) {
    const spawner = sessionFastPaths.get(sandbox)?.spawnBounded;
    if (spawner !== undefined && options.stdin !== true) {
        return await spawner(options);
    }
    return await sandbox.spawn(options);
}
