export const nodeBuffer = typeof Buffer === "function" ? Buffer : undefined;
export function readEnv(name) {
    return typeof process === "undefined" ? undefined : process.env[name];
}
export function nodeCwd() {
    return typeof process === "undefined" ? undefined : process.cwd();
}
export function nodeBuiltin(id) {
    return typeof process === "undefined"
        ? undefined
        : process.getBuiltinModule?.(id);
}
export function requireEveInternal(subpath, callerUrl, feature) {
    const nodeModule = nodeBuiltin("node:module");
    if (nodeModule === undefined) {
        throw new Error(`${feature} requires a Node.js runtime.`);
    }
    const hash = "#";
    const specifier = `${hash}${subpath}`;
    const localReq = nodeModule.createRequire(callerUrl);
    try {
        return localReq(specifier);
    }
    catch (localError) {
        const code = localError?.code;
        if (code !== "ERR_PACKAGE_IMPORT_NOT_DEFINED" && code !== "MODULE_NOT_FOUND") {
            throw localError;
        }
        const cwd = nodeCwd();
        const searchPaths = cwd === undefined ? undefined : [cwd];
        const pkgName = "eve";
        const resolvedEve = localReq.resolve(pkgName, searchPaths ? { paths: searchPaths } : undefined);
        return nodeModule.createRequire(resolvedEve)(specifier);
    }
}
