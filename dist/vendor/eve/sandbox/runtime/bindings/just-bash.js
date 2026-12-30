// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/sandbox/runtime/bindings/just-bash.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { randomUUID } from "node:crypto";
import {} from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, readdir, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { copyDirectoryAtomically, pathExists, resolveLocalProviderSessionRootPath, resolveLocalProviderTemplateRootPath, resolveLocalProviderTemplatesDirectory, touchDirectory, } from "./local-provider-utils.js";
import { createBashSandbox, importJustBashModule, installJustBashModule, } from "./just-bash-runtime.js";
import { LOCAL_SANDBOX_TEMPLATE_RECENT_WINDOW_MS, LOCAL_SANDBOX_TEMPLATE_RETAIN_COUNT, selectStaleTemplateEntries, } from "./local-template-prune.js";
import { createSandboxProviderIdentity } from "../provider-identity.js";
import { SandboxSessionGoneError, SandboxTemplateNotProvisionedError, } from "../../../public/sandbox/provider.js";
import { resolveSandboxCacheDirectory } from "../../../../../sandbox/shims/environment.js";
import { isErrnoCode, isObject } from "../../../shared/guards.js";
import { invalidPreparedSandboxArtifactError, invalidSandboxSessionStateError, } from "../../../shared/sandbox-recorded-data-error.js";
const FALLBACK_PREFIX = "eve-sandbox-cache-";
const PROVIDER_DIR = "just-bash";
export const JUST_BASH_PROVIDER_NAME = "just-bash";
const fallbackStoragePaths = new Map();
export function createJustBashSandboxProvider(options = {}) {
    const autoInstall = options.autoInstall ?? true;
    const interpreters = {
        ...(options.javascript === true && { javascript: true }),
        ...(options.python === true && { python: true }),
    };
    const connect = async (context, rootPath, storagePath) => createBashSandbox({
        ...interpreters,
        experimental: options.experimental,
        justBash: await importJustBashModule(context.resolveProjectPath(".")),
        resolveProjectPath: (path) => context.resolveProjectPath(path),
        rootPath,
        storagePath,
    });
    return {
        async onSessionEnd(context, state) {
            if (state != null) {
                const loc = sessionLocation(context.storagePath, state.rootPath);
                if (loc !== undefined &&
                    (!loc.fallback ||
                        ((await verifyFallbackRoot(loc.storagePath, false)) &&
                            (await isOwnedDir(loc.rootPath, { allowMissing: true }))))) {
                    await rm(loc.rootPath, { force: true, recursive: true });
                }
                return;
            }
            const key = sessionKey(context);
            try {
                await rm(resolveLocalProviderSessionRootPath(context.storagePath, PROVIDER_DIR, key), {
                    force: true,
                    recursive: true,
                });
            }
            catch (error) {
                if (!isReadOnlyError(error))
                    throw error;
            }
            const pending = fallbackStoragePaths.get(context.storagePath);
            if (pending !== undefined) {
                const fallbackStoragePath = await pending;
                if (await verifyFallbackRoot(fallbackStoragePath, false)) {
                    const fallbackRootPath = resolveLocalProviderSessionRootPath(fallbackStoragePath, PROVIDER_DIR, key);
                    if (await isOwnedDir(fallbackRootPath, { allowMissing: true })) {
                        await rm(fallbackRootPath, { force: true, recursive: true });
                    }
                }
            }
        },
        async prepare(context) {
            const templateKey = context.templateKey({ ...interpreters, version: 2 }).slice(0, 24);
            const templateRootPath = resolveLocalProviderTemplateRootPath(context.storagePath, PROVIDER_DIR, templateKey);
            if (await pathExists(templateRootPath)) {
                await touchDirectory(templateRootPath);
                context.log("reusing cached template filesystem");
                return { templateKey };
            }
            const temporaryRootPath = `${templateRootPath}.${randomUUID()}.tmp`;
            let published = false;
            const templateSandbox = await createBashSandbox({
                ...interpreters,
                justBash: await installJustBashModule({
                    appRoot: context.resolveProjectPath("."),
                    autoInstall,
                }),
                resolveProjectPath: (path) => context.resolveProjectPath(path),
                rootPath: temporaryRootPath,
                storagePath: context.storagePath,
            });
            try {
                await context.populate(templateSandbox);
                await templateSandbox.captureState();
                await mkdir(dirname(templateRootPath), { recursive: true });
                try {
                    await rename(temporaryRootPath, templateRootPath);
                    published = true;
                }
                catch (error) {
                    if (await pathExists(templateRootPath))
                        return { templateKey };
                    throw error;
                }
            }
            finally {
                await templateSandbox.stop();
                if (!published)
                    await rm(temporaryRootPath, { force: true, recursive: true });
            }
            return { templateKey };
        },
        async resume(context, _artifact, stateValue) {
            const { rootPath } = requireSessionState(stateValue);
            const loc = sessionLocation(context.storagePath, rootPath);
            const valid = loc !== undefined &&
                (loc.fallback
                    ? (await verifyFallbackRoot(loc.storagePath, false)) && (await isOwnedDir(loc.rootPath))
                    : await pathExists(loc.rootPath));
            if (!valid) {
                throw new SandboxSessionGoneError(`just-bash session root "${rootPath}" no longer exists.`);
            }
            return await connect(context, loc.rootPath, loc.storagePath);
        },
        async start(context, _openOptions, artifactValue) {
            const { templateKey } = requirePreparedArtifact(artifactValue);
            const templateRootPath = resolveLocalProviderTemplateRootPath(context.storagePath, PROVIDER_DIR, templateKey);
            const key = sessionKey(context);
            let storagePath = context.storagePath;
            let rootPath = resolveLocalProviderSessionRootPath(storagePath, PROVIDER_DIR, key);
            try {
                await ensureSessionRoot(templateRootPath, rootPath);
            }
            catch (error) {
                if (!isReadOnlyError(error))
                    throw error;
                storagePath = await writableFallbackRoot(context.storagePath);
                rootPath = resolveLocalProviderSessionRootPath(storagePath, PROVIDER_DIR, key);
                if (!(await isOwnedDir(rootPath, { allowMissing: true }))) {
                    throw new Error(`Refusing to use untrusted fallback session root "${rootPath}".`);
                }
                await ensureSessionRoot(templateRootPath, rootPath);
            }
            return {
                connection: await connect(context, rootPath, storagePath),
                state: { rootPath, version: 2 },
            };
        },
        toolSessions: true,
    };
}
const sessionKey = (context) => createSandboxProviderIdentity({ sessionId: context.session.id, version: 2 }).slice(0, 24);
const isReadOnlyError = (error) => isErrnoCode(error, "EROFS") || isErrnoCode(error, "EACCES") || isErrnoCode(error, "EPERM");
async function isOwnedDir(path, options = {}) {
    let info;
    try {
        info = await lstat(path);
    }
    catch (error) {
        return options.allowMissing === true && isErrnoCode(error, "ENOENT");
    }
    if (!info.isDirectory())
        return false;
    if (typeof process.getuid === "function") {
        if (info.uid !== process.getuid())
            return false;
        if (options.requirePrivate === true && (info.mode & 0o077) !== 0)
            return false;
    }
    return true;
}
async function verifyFallbackRoot(fallbackRoot, create) {
    if (!(await isOwnedDir(fallbackRoot, { requirePrivate: true })))
        return false;
    for (const dir of [
        join(fallbackRoot, PROVIDER_DIR),
        join(fallbackRoot, PROVIDER_DIR, "sessions"),
    ]) {
        if (create) {
            try {
                await mkdir(dir, { mode: 0o700 });
            }
            catch (error) {
                if (isErrnoCode(error, "EEXIST")) {
                    if (!(await isOwnedDir(dir, { requirePrivate: true })))
                        return false;
                }
                else if (isErrnoCode(error, "ENOENT")) {
                    return false;
                }
                else {
                    throw error;
                }
            }
        }
        else if (!(await isOwnedDir(dir, { allowMissing: true, requirePrivate: true }))) {
            return false;
        }
    }
    return true;
}
function sessionLocation(storagePath, rootPath) {
    const resolvedRoot = resolve(rootPath);
    if (resolvedRoot !== rootPath)
        return undefined;
    const sessionsDir = dirname(resolvedRoot);
    if (resolvedRoot === sessionsDir)
        return undefined;
    if (sessionsDir === resolve(storagePath, PROVIDER_DIR, "sessions")) {
        return { fallback: false, rootPath: resolvedRoot, storagePath };
    }
    const providerDir = dirname(sessionsDir);
    const fallbackRoot = dirname(providerDir);
    const fallbackName = basename(fallbackRoot);
    if (basename(sessionsDir) === "sessions" &&
        basename(providerDir) === PROVIDER_DIR &&
        fallbackName.startsWith(FALLBACK_PREFIX) &&
        fallbackName.length > FALLBACK_PREFIX.length &&
        dirname(fallbackRoot) === resolve(tmpdir())) {
        return { fallback: true, rootPath: resolvedRoot, storagePath: fallbackRoot };
    }
    return undefined;
}
async function writableFallbackRoot(storagePath) {
    const existing = fallbackStoragePaths.get(storagePath);
    if (existing !== undefined) {
        const dir = await existing;
        if (await verifyFallbackRoot(dir, true))
            return dir;
        const pending = fallbackStoragePaths.get(storagePath);
        if (pending !== undefined && pending !== existing)
            return await pending;
    }
    const creation = (async () => {
        const dir = await mkdtemp(join(resolve(tmpdir()), FALLBACK_PREFIX));
        if (process.platform !== "win32")
            await chmod(dir, 0o700);
        await mkdir(join(dir, PROVIDER_DIR), { mode: 0o700 });
        await mkdir(join(dir, PROVIDER_DIR, "sessions"), { mode: 0o700 });
        return dir;
    })().catch((error) => {
        if (fallbackStoragePaths.get(storagePath) === creation)
            fallbackStoragePaths.delete(storagePath);
        throw error;
    });
    fallbackStoragePaths.set(storagePath, creation);
    return await creation;
}
async function ensureSessionRoot(templateRootPath, sessionRootPath) {
    if (await pathExists(sessionRootPath))
        return;
    if (!(await pathExists(templateRootPath))) {
        throw new SandboxTemplateNotProvisionedError({
            providerName: JUST_BASH_PROVIDER_NAME,
            reason: "The template directory does not exist: it was deleted, or the build ran on another machine.",
            templateKey: templateRootPath,
        });
    }
    await copyDirectoryAtomically(templateRootPath, sessionRootPath);
}
export async function pruneJustBashSandboxTemplates(input) {
    const templatesDirectory = resolveLocalProviderTemplatesDirectory(resolveSandboxCacheDirectory(input.appRoot), PROVIDER_DIR);
    const now = input.now ?? Date.now();
    const recentWindowMs = input.recentWindowMs ?? LOCAL_SANDBOX_TEMPLATE_RECENT_WINDOW_MS;
    const retainCount = input.retainCount ?? LOCAL_SANDBOX_TEMPLATE_RETAIN_COUNT;
    let entries;
    try {
        entries = await readdir(templatesDirectory, { withFileTypes: true });
    }
    catch (error) {
        if (isErrnoCode(error, "ENOENT"))
            return;
        throw error;
    }
    const directories = await Promise.all(entries
        .filter((entry) => entry.isDirectory())
        .map(async (entry) => {
        const path = join(templatesDirectory, entry.name);
        return {
            isTemporary: entry.name.endsWith(".tmp"),
            mtimeMs: (await stat(path)).mtimeMs,
            path,
        };
    }));
    const stale = [
        ...selectStaleTemplateEntries(directories.filter((d) => !d.isTemporary), { now, recentWindowMs, retainCount }),
        ...selectStaleTemplateEntries(directories.filter((d) => d.isTemporary), { now, recentWindowMs, retainCount: 0 }),
    ];
    await Promise.all(stale.map((entry) => rm(entry.path, { force: true, recursive: true })));
}
function requirePreparedArtifact(artifact) {
    if (!isObject(artifact) || typeof artifact.templateKey !== "string") {
        throw invalidPreparedSandboxArtifactError("just-bash sandbox");
    }
    return { templateKey: artifact.templateKey };
}
function requireSessionState(state) {
    if (!isObject(state) || state.version !== 2 || typeof state.rootPath !== "string") {
        throw invalidSandboxSessionStateError("just-bash sandbox");
    }
    return { rootPath: state.rootPath, version: 2 };
}
