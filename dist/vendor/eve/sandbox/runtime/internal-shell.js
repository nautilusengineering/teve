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
    const { jobsRoot, runFast, skillsRoot, spawnBounded, writeCanonicalFiles } = paths;
    sessionFastPaths.set(target, {
        ...(jobsRoot !== undefined && { jobsRoot }),
        ...(runFast !== undefined && {
            runFast: (options) => runFast({ ...options, signal: wrapSignal(options.signal) }),
        }),
        ...(skillsRoot !== undefined && { skillsRoot }),
        ...(spawnBounded !== undefined && {
            spawnBounded: (options) => spawnBounded({ ...options, signal: wrapSignal(options.signal) }),
        }),
        ...(writeCanonicalFiles !== undefined && {
            writeCanonicalFiles: (options) => writeCanonicalFiles({ ...options, signal: wrapSignal(options.signal) }),
        }),
    });
    return target;
}
export async function runInternalCommand(sandbox, options) {
    const runner = sessionFastPaths.get(sandbox)?.runFast;
    if (runner !== undefined) {
        return await runner(options);
    }
    const { maxOutputBytes: _maxOutputBytes, readOnly: _readOnly, ...runOptions } = options;
    return await sandbox.run(runOptions);
}
export async function spawnBoundedCommand(sandbox, options) {
    const spawner = sessionFastPaths.get(sandbox)?.spawnBounded;
    if (spawner !== undefined && options.stdin !== true) {
        return await spawner(options);
    }
    return await sandbox.spawn(options);
}
export function isCanonicalSandboxPath(path) {
    if (path.length === 0 || !path.startsWith("/") || path.includes("\0"))
        return false;
    if (path === "/")
        return true;
    if (path.endsWith("/"))
        return false;
    for (const segment of path.slice(1).split("/")) {
        if (segment.length === 0 || segment === "." || segment === "..")
            return false;
    }
    return true;
}
export function hasCanonicalFileWriter(sandbox) {
    return sessionFastPaths.get(sandbox)?.writeCanonicalFiles !== undefined;
}
export async function writeCanonicalFiles(sandbox, options) {
    const writer = sessionFastPaths.get(sandbox)?.writeCanonicalFiles;
    if (writer !== undefined && options.files.every((file) => isCanonicalSandboxPath(file.path))) {
        await writer(options);
        return;
    }
    await sandbox.writeFiles({ files: options.files, signal: options.signal });
}
export async function writeCanonicalTextFile(sandbox, options) {
    const writer = sessionFastPaths.get(sandbox)?.writeCanonicalFiles;
    if (writer !== undefined && isCanonicalSandboxPath(options.path)) {
        await writer({
            evictPaths: options.evictPaths,
            files: [
                {
                    content: Buffer.from(options.content, (options.encoding ?? "utf-8")),
                    path: options.path,
                },
            ],
            signal: options.signal,
        });
        return;
    }
    const { evictPaths: _evictPaths, ...writeOptions } = options;
    await sandbox.writeTextFile(writeOptions);
}
