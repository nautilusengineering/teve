// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/sandbox/runtime/bindings/just-bash-runtime.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { pathExists } from "./local-provider-utils.js";
import { adaptMultiplexedCommandToSandboxProcess } from "../multiplexed-command.js";
import { shellQuote } from "../shell-quote.js";
import { importOptionalEnginePackage } from "../../../../../sandbox/shims/optional-package.js";
import { loadOptionalEnginePackage } from "../../../../../sandbox/shims/optional-package.js";
import { SANDBOX_AGENT_ENV } from "../../../public/sandbox/provider.js";
import { WORKSPACE_ROOT } from "../../workspace-types.js";
import { isObject } from "../../../shared/guards.js";
const LOCAL_SANDBOX_METADATA_VERSION = 1;
const LOCAL_SANDBOX_FILESYSTEM_DIRECTORY_NAME = "fs";
const LOCAL_SANDBOX_METADATA_FILE_NAME = "metadata.json";
const JUST_BASH_PACKAGE = {
    importModule: async () => await import("just-bash"),
    missingMessage: "The just-bash sandbox provider requires the `just-bash` package, which is not bundled " +
        "with eve. Install it in your application (for example `pnpm add -D just-bash`), or use " +
        "DockerSandbox or DefaultSandbox instead.",
    packageName: "just-bash",
};
export async function installJustBashModule(input) {
    return await loadOptionalEnginePackage({
        ...JUST_BASH_PACKAGE,
        appRoot: input.appRoot,
        autoInstall: input.autoInstall,
        ignoredOptionalDependencies: ["@mongodb-js/zstd", "node-liblzma"],
    });
}
export async function importJustBashModule(appRoot) {
    return await importOptionalEnginePackage({ ...JUST_BASH_PACKAGE, appRoot });
}
export async function createBashSandbox(input) {
    const { justBash } = input;
    const filesystemRootPath = resolveLocalSandboxFilesystemRootPath(input.rootPath);
    const metadataPath = resolveLocalSandboxMetadataPath(input.rootPath);
    const metadata = await readLocalMetadata(metadataPath);
    await mkdir(filesystemRootPath, { recursive: true });
    const defaultFilesystem = runFilesystemMutationsTrusted(new justBash.ReadWriteFs({
        allowSymlinks: true,
        maxFileReadSize: Number.MAX_SAFE_INTEGER,
        root: filesystemRootPath,
    }), justBash.DefenseInDepthBox);
    let filesystem = defaultFilesystem;
    const customFilesystem = input.experimental?.filesystem;
    if (customFilesystem !== undefined) {
        try {
            filesystem = await customFilesystem({
                defaultFilesystem,
                resolveProjectPath: (path) => input.resolveProjectPath(path),
                storagePath: input.storagePath,
                justBash,
            });
        }
        catch (error) {
            throw new Error("Failed to create the custom just-bash filesystem.", { cause: error });
        }
        if (filesystem !== defaultFilesystem) {
            filesystem = runFilesystemMutationsTrusted(filesystem, justBash.DefenseInDepthBox);
        }
    }
    await filesystem.mkdir(WORKSPACE_ROOT, { recursive: true });
    const sandbox = await justBash.Sandbox.create({
        cwd: WORKSPACE_ROOT,
        customCommands: [
            justBash.defineCommand("realpath", async (args, context) => {
                const path = args.at(-1);
                if (args.length !== 4 ||
                    args[0] !== "-e" ||
                    args[1] !== "-z" ||
                    args[2] !== "--" ||
                    !path) {
                    return { stdout: "", stderr: "realpath: expected -e -z -- path", exitCode: 2 };
                }
                try {
                    const real = await context.fs.realpath(path);
                    await context.fs.stat(real);
                    return { stdout: real + "\0", stderr: "", exitCode: 0 };
                }
                catch (error) {
                    return { stdout: "", stderr: `realpath: ${String(error)}`, exitCode: 1 };
                }
            }),
            ...(input.experimental?.customCommands ?? []),
        ],
        env: metadata === null ? undefined : { ...metadata.env },
        fs: filesystem,
        javascript: input.javascript,
        network: {
            dangerouslyAllowFullInternetAccess: true,
        },
        python: input.python,
    });
    return {
        async captureState() {
            await writeLocalMetadata(metadataPath, {
                env: { ...sandbox.bashEnvInstance.getEnv() },
                version: LOCAL_SANDBOX_METADATA_VERSION,
            });
        },
        async readFile({ path }) {
            try {
                return await filesystem.readFileBuffer(path);
            }
            catch (error) {
                if (!(await filesystem.exists(path)))
                    return null;
                throw error;
            }
        },
        async removePath(options) {
            await filesystem.rm(options.path, {
                force: options.force,
                recursive: options.recursive,
            });
        },
        async spawn(options) {
            if (options.signal?.aborted) {
                throw new DOMException("The operation was aborted.", "AbortError");
            }
            if (options.stdin === true) {
                throw new Error("The just-bash sandbox does not support `stdin` on spawn yet.");
            }
            const wrapped = `( cd ${shellQuote(options.workingDirectory)} && {\n${options.command}\n} )`;
            const command = await sandbox.runCommand({
                args: [wrapped],
                cmd: "eval",
                detached: true,
                env: { ...SANDBOX_AGENT_ENV, ...options.env },
                signal: options.signal,
            });
            return adaptMultiplexedCommandToSandboxProcess({
                abortSignal: options.signal,
                command,
                getOutput: (log) => log.type,
            });
        },
        async stop() {
            await sandbox.stop();
        },
        async writeFiles({ files }) {
            for (const file of files) {
                await filesystem.mkdir(dirname(file.path), { recursive: true });
                await filesystem.writeFile(file.path, file.content);
            }
        },
    };
}
function resolveLocalSandboxFilesystemRootPath(rootPath) {
    return `${rootPath}/${LOCAL_SANDBOX_FILESYSTEM_DIRECTORY_NAME}`;
}
function resolveLocalSandboxMetadataPath(rootPath) {
    return `${rootPath}/${LOCAL_SANDBOX_METADATA_FILE_NAME}`;
}
async function readLocalMetadata(metadataPath) {
    if (!(await pathExists(metadataPath))) {
        return null;
    }
    const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
    if (!isObject(metadata) ||
        metadata.version !== LOCAL_SANDBOX_METADATA_VERSION ||
        !isStringRecord(metadata.env)) {
        return null;
    }
    return {
        env: metadata.env,
        version: LOCAL_SANDBOX_METADATA_VERSION,
    };
}
async function writeLocalMetadata(metadataPath, metadata) {
    await mkdir(dirname(metadataPath), { recursive: true });
    await writeFile(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`);
}
function isStringRecord(value) {
    return isObject(value) && Object.values(value).every((entry) => typeof entry === "string");
}
const FILESYSTEM_MUTATION_METHODS = new Set([
    "appendFile",
    "chmod",
    "cp",
    "createExclusive",
    "link",
    "mkdir",
    "mv",
    "rm",
    "symlink",
    "utimes",
    "writeFile",
]);
function wrapFilesystemMethod(target, property, value, defenseInDepthBox) {
    if (!FILESYSTEM_MUTATION_METHODS.has(property))
        return value.bind(target);
    return (...args) => defenseInDepthBox.runTrustedAsync(() => Reflect.apply(value, target, args));
}
function runFilesystemMutationsTrusted(filesystem, defenseInDepthBox) {
    const prototype = Object.getPrototypeOf(filesystem);
    if (prototype === Object.prototype || prototype === null) {
        const wrapped = Object.create(prototype);
        for (const property of Reflect.ownKeys(filesystem)) {
            const descriptor = Reflect.getOwnPropertyDescriptor(filesystem, property);
            if (descriptor === undefined)
                continue;
            if ("value" in descriptor) {
                Object.defineProperty(wrapped, property, {
                    ...descriptor,
                    value: typeof descriptor.value === "function"
                        ? wrapFilesystemMethod(filesystem, property, descriptor.value, defenseInDepthBox)
                        : descriptor.value,
                });
            }
            else {
                Object.defineProperty(wrapped, property, {
                    ...descriptor,
                    get: descriptor.get === undefined
                        ? undefined
                        : () => {
                            const value = Reflect.apply(descriptor.get, filesystem, []);
                            return typeof value === "function"
                                ? wrapFilesystemMethod(filesystem, property, value, defenseInDepthBox)
                                : value;
                        },
                    set: descriptor.set === undefined
                        ? undefined
                        : (next) => {
                            Reflect.apply(descriptor.set, filesystem, [next]);
                        },
                });
            }
        }
        return wrapped;
    }
    return new Proxy(filesystem, {
        get(target, property) {
            const value = Reflect.get(target, property, target);
            if (typeof value !== "function" || property === "constructor")
                return value;
            const descriptor = Reflect.getOwnPropertyDescriptor(target, property);
            if (descriptor !== undefined &&
                !descriptor.configurable &&
                "value" in descriptor &&
                !descriptor.writable) {
                return value;
            }
            return wrapFilesystemMethod(target, property, value, defenseInDepthBox);
        },
    });
}
