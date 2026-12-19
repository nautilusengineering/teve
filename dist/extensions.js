import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { defineDynamic } from "./define.js";
const PACKAGE = "@nautilusengineering/teve";
async function resolveImport(builder, args) {
    if (args.path === PACKAGE || args.path.startsWith(`${PACKAGE}/`)) {
        return { path: fileURLToPath(import.meta.resolve(args.path)), external: false, errors: [] };
    }
    return await builder.resolve(args.path, {
        kind: args.kind, resolveDir: args.resolveDir, importer: args.importer, pluginData: true,
    });
}
export async function readProjectInstructions(project, context, abortSignal) {
    let failed = false;
    try {
        const value = await project.resolve({
            ...context,
            messages: () => Promise.reject(new Error("ctx.messages() is not available to project instructions. Read the sandbox instead.")),
            async memo(_key, run) {
                try {
                    return await run({ abortSignal });
                }
                catch (error) {
                    failed = true;
                    throw error;
                }
            },
        });
        if (value === null || value === undefined)
            return failed ? undefined : "";
        const { content } = value;
        return typeof content === "string" ? content : undefined;
    }
    catch {
        return undefined;
    }
}
const DECLARATION = /^extension\.m?[jt]s$/;
export const MODULE_FILE = /(?<!\.d)\.m?[jt]s$/;
const IGNORED = /\.(test|spec)\./;
function declarationIn(dir) {
    if (!existsSync(dir))
        return;
    const files = readdirSync(dir).filter((file) => DECLARATION.test(file));
    if (files.length > 1)
        throw new Error(`${dir} has multiple extension declarations. Keep only one.`);
    return files[0] && path.join(dir, files[0]);
}
function declarationOf(resolved, specifier) {
    if (DECLARATION.test(path.basename(resolved)))
        return resolved;
    if (specifier.startsWith(".") || path.isAbsolute(specifier))
        return;
    for (let dir = path.dirname(resolved); dir !== path.dirname(dir); dir = path.dirname(dir)) {
        const file = path.join(dir, "package.json");
        if (!existsSync(file))
            continue;
        const pkg = JSON.parse(readFileSync(file, "utf8"));
        if (pkg.name !== specifier)
            return;
        const roots = pkg.teve?.extension ?? pkg.eve?.extension;
        if (!roots)
            return;
        for (const folder of [roots.dist, roots.source]) {
            if (typeof folder !== "string" || !folder)
                continue;
            const candidate = path.resolve(dir, folder);
            const rel = path.relative(dir, candidate);
            if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
                throw new Error(`${specifier}: extension directory "${folder}" must stay inside the package.`);
            }
            const entry = declarationIn(candidate);
            if (entry)
                return entry;
        }
        throw new Error(`No extension declaration found in ${specifier}. Check the package's extension directory.`);
    }
}
export async function discoverExtensions(dir) {
    const folder = path.join(dir, "extensions");
    if (!existsSync(folder))
        return [];
    const mounts = new Map();
    for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.name.startsWith(".") || IGNORED.test(entry.name))
            continue;
        const full = path.join(folder, entry.name);
        const overrides = entry.isDirectory() ? full : undefined;
        const file = overrides ? declarationIn(overrides) : MODULE_FILE.test(entry.name) ? full : undefined;
        if (!file) {
            if (overrides)
                throw new Error(`${full}/extension.ts is missing. Add a mount or remove the directory.`);
            continue;
        }
        const name = overrides ? entry.name : entry.name.replace(MODULE_FILE, "");
        if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,60}$/.test(name) || name.includes("__") || name === "eve" || name === "teve") {
            throw new Error(`${file}: invalid or reserved extension name "${name}". Rename the mount.`);
        }
        if (mounts.has(name))
            throw new Error(`Duplicate extension mount "${name}". Keep one file or directory.`);
        mounts.set(name, { file, name, overrides });
    }
    if (!mounts.size)
        return [];
    const declarations = new Map();
    const discover = {
        name: "teve-extension-discovery",
        setup(builder) {
            builder.onResolve({ filter: /.*/ }, async (args) => {
                if (!args.importer || args.pluginData)
                    return;
                const result = await resolveImport(builder, args);
                if (result.errors.length)
                    return { errors: result.errors };
                const declaration = result.external ? undefined : declarationOf(result.path, args.path);
                if (declaration) {
                    if (declarations.has(args.importer))
                        throw new Error("Import exactly one extension in each mount.");
                    declarations.set(args.importer, { specifier: args.path, declaration });
                }
                return { path: args.path, external: true };
            });
        },
    };
    await build({
        entryPoints: [...mounts.values()].map(({ file }) => file),
        outdir: folder, bundle: true, write: false, platform: "node", format: "esm", logLevel: "silent", plugins: [discover],
    });
    return [...mounts.values()].map((mount) => {
        const source = declarations.get(mount.file);
        if (!source)
            throw new Error(`${mount.file}: import an extension package or its extension.ts declaration.`);
        const root = path.dirname(source.declaration);
        for (const dir of [root, ...(mount.overrides ? [mount.overrides] : [])]) {
            const invalid = readdirSync(dir).find((file) => /^(?:agent|instrumentation|memory|sandbox|extensions)(?:\.m?[jt]s)?$/.test(file));
            if (invalid)
                throw new Error(`${dir}/${invalid}: an extension cannot define ${invalid}. Configure it on the agent.`);
        }
        return { ...mount, ...source };
    });
}
function extensionImports(mount) {
    return {
        name: "teve-extension-imports",
        setup(builder) {
            builder.onResolve({ filter: /.*/ }, async (args) => {
                if (args.pluginData)
                    return;
                const relative = args.path.startsWith(".") || path.isAbsolute(args.path);
                if (args.path === mount.specifier && (!relative || args.importer === mount.file) && args.importer !== mount.declaration) {
                    return { path: mount.declaration };
                }
                if (args.path === "eve/tools/approval") {
                    return { path: fileURLToPath(import.meta.resolve(`${PACKAGE}/tools/approval`)), external: true };
                }
                if (relative)
                    return;
                const resolved = await resolveImport(builder, args);
                if (resolved.errors.length)
                    return { errors: resolved.errors };
                const local = resolved.path.startsWith(path.dirname(mount.declaration) + path.sep)
                    || args.path === mount.specifier + "/tools";
                return { path: resolved.path, external: !local };
            });
        },
    };
}
function importErrorMessage(error) {
    if (!(error instanceof Error))
        return "Check the extension configuration and its imports.";
    if (error.message.startsWith("Extension config must validate synchronously")) {
        return "Extension config must validate synchronously.";
    }
    if (error.message.startsWith("Invalid extension config:")) {
        const paths = error.message
            .slice("Invalid extension config:".length)
            .split(";")
            .map((part) => part.trim().match(/^([A-Za-z0-9_$.-]+):/)?.[1])
            .filter((part) => part !== undefined);
        return paths.length > 0 ? `Invalid extension config. Check ${[...new Set(paths)].join(", ")}.` : "Invalid extension config.";
    }
    if (error.code === "ERR_MODULE_NOT_FOUND")
        return error.message;
    return "Check the extension configuration and its imports.";
}
export async function importExtension(root, buildDir, mount, files) {
    const statements = files.map((file, index) => `export * as m${index} from ${JSON.stringify(file)};`);
    const result = await build({
        absWorkingDir: root,
        stdin: {
            contents: [`export { default as mount } from ${JSON.stringify(mount.file)};`, ...statements].join("\n"),
            resolveDir: root,
        },
        outdir: path.join(buildDir, "extensions", mount.name),
        entryNames: "[name]-[hash]",
        bundle: true, platform: "node", format: "esm", target: "node24", metafile: true, logLevel: "silent",
        plugins: [extensionImports(mount)],
    });
    const file = Object.entries(result.metafile.outputs).find(([, output]) => output.entryPoint !== undefined)?.[0];
    if (!file)
        throw new Error(`${path.relative(root, mount.file)}: failed to bundle extension.`);
    const loaded = await import(pathToFileURL(path.resolve(root, file)).href).catch((error) => {
        throw new Error(`${path.relative(root, mount.file)}: ${importErrorMessage(error)}`, { cause: error });
    });
    const handle = loaded.mount;
    const bare = typeof handle === "function" &&
        typeof handle[Symbol.for("eve.extension-bind-validated")] === "function";
    if (bare && handle.schema !== undefined)
        throw new Error(`${mount.file}: call the extension with its configuration.`);
    if (!bare && handle?.[Symbol.for("eve.mounted-extension")] !== true) {
        throw new Error(`${mount.file}: default-export a mounted extension.`);
    }
    return {
        file,
        modules: new Map(files.map((source, index) => {
            const exports = loaded[`m${index}`];
            const value = exports.default;
            const resolver = value && typeof value === "object" ? Reflect.get(value, Symbol.for("eve.dynamic")) : undefined;
            const normalized = typeof resolver === "function" ? { ...exports, default: defineDynamic(resolver) } : exports;
            return [source, { exports: normalized, file }];
        })),
    };
}
