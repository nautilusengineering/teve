// Adapted from execution/sandbox/ensure.ts, execution/sandbox/prewarm.ts,
// execution/session/idle-sandbox-step.ts and context/build-callback-context.ts in
// vercel/eve@08034cde67d2.
// Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
import { createHash, randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { copyDirectoryAtomically } from "../vendor/eve/sandbox/runtime/bindings/local-provider-utils.js";
import { sandboxConnectionDisposal } from "../vendor/eve/sandbox/runtime/connection-disposal.js";
import { createLoggingSandboxSession } from "../vendor/eve/sandbox/runtime/logging-session.js";
import { createSandboxProviderFiles } from "../vendor/eve/sandbox/runtime/provider-files.js";
import { createSandboxProviderIdentity } from "../vendor/eve/sandbox/runtime/provider-identity.js";
import { createConnectionSession } from "../vendor/eve/sandbox/runtime/session.js";
import { recordedSandboxStopsIdle, resolvePersistedSandboxSessionState, resolveRecordedSandboxProvider, } from "../vendor/eve/sandbox/state.js";
import { getSandboxEnvironmentRuntime, runWithSandboxConstructorRuntime, } from "../vendor/eve/context/sandbox-environment.js";
import { isSandboxPreparedArtifact } from "../vendor/eve/shared/sandbox-provider.js";
import { SandboxSessionGoneError } from "../vendor/eve/shared/sandbox-session-gone-error.js";
import { shellQuote } from "../vendor/eve/shared/shell-quote.js";
import { MODEL_SKILL_ROOT, resolveSandboxModelPath, resolveSandboxSkillRoot } from "../vendor/eve/sandbox/skill-paths.js";
import { resolveSandboxCacheDirectory } from "./shims/environment.js";
function listFiles(dir) {
    if (!existsSync(dir))
        return [];
    return readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
        .sort();
}
export function buildSandboxResources(input) {
    const read = (dir, prefix) => listFiles(dir).map((file) => ({ relativePath: prefix + file, content: readFileSync(path.join(dir, file)) }));
    const workspace = read(input.workspaceDir, "");
    const skills = input.skillDirs.flatMap((skill) => read(skill.dir, `${skill.name}/`));
    if (workspace.length === 0 && skills.length === 0)
        return { workspace, skills };
    const hash = createHash("sha256");
    for (const [kind, files] of [
        ["workspace", workspace],
        ["skills", skills],
    ]) {
        for (const file of files)
            hash.update(`${kind}\0${file.relativePath}\0${file.content.length}\0`).update(file.content);
    }
    const key = hash.digest("hex").slice(0, 32);
    const target = path.join(input.buildDir, "sandbox-resources", key);
    if (!existsSync(target)) {
        const temporary = `${target}.${randomUUID()}.tmp`;
        mkdirSync(temporary, { recursive: true });
        if (workspace.length > 0)
            cpSync(input.workspaceDir, path.join(temporary, "workspace"), { recursive: true });
        for (const skill of input.skillDirs) {
            cpSync(skill.dir, path.join(temporary, "skills", skill.name), { recursive: true });
        }
        try {
            renameSync(temporary, target);
        }
        catch (error) {
            rmSync(temporary, { recursive: true, force: true });
            if (!existsSync(target))
                throw error;
        }
    }
    return { key, path: target, workspace, skills };
}
function withLifecycle(sandbox, deleteSandbox, stop) {
    return new Proxy(Object.create(null), {
        get(_target, property) {
            if (property === "delete")
                return deleteSandbox;
            if (property === "stop")
                return stop;
            const value = Reflect.get(sandbox, property, sandbox);
            return typeof value === "function" ? value.bind(sandbox) : value;
        },
        getOwnPropertyDescriptor(_target, property) {
            if (property === "delete" || property === "stop") {
                return { configurable: true, enumerable: true, writable: false };
            }
            const descriptor = Reflect.getOwnPropertyDescriptor(sandbox, property);
            return descriptor === undefined ? undefined : { ...descriptor, configurable: true };
        },
        has(_target, property) {
            return property === "delete" || property === "stop" || Reflect.has(sandbox, property);
        },
        ownKeys() {
            return [...new Set([...Reflect.ownKeys(sandbox), "delete", "stop"])];
        },
    });
}
async function copyMountedResources(session, quotedRoot) {
    const workspace = shellQuote(session.resolvePath("."));
    const skillsRoot = shellQuote(await resolveSandboxSkillRoot({ sandbox: session }));
    const result = await session.run({
        command: [
            "set -e",
            `if [ -d ${quotedRoot}/workspace ]; then cp -a ${quotedRoot}/workspace/. ${workspace}/; fi`,
            `if [ -d ${quotedRoot}/skills ]; then`,
            `  rm -rf ${skillsRoot}`,
            `  mkdir -p ${skillsRoot}`,
            `  cp -a ${quotedRoot}/skills/. ${skillsRoot}/`,
            "fi",
        ].join("\n"),
    });
    if (result.exitCode !== 0) {
        throw new Error(`Failed to copy the workspace and skill files into the sandbox: ${result.stderr || result.stdout}`);
    }
}
function assertSandboxIdentity(value, at, seen) {
    if (value === null || value === undefined || typeof value === "function")
        return;
    if (typeof value === "string" || typeof value === "boolean")
        return;
    if (typeof value === "number" && Number.isFinite(value))
        return;
    const prototype = typeof value === "object" ? Object.getPrototypeOf(value) : undefined;
    const plain = Array.isArray(value) || prototype === Object.prototype || prototype === null;
    if (typeof value !== "object" || !plain) {
        throw new Error(`ctx.templateKey() accepts only JSON values, plain objects, arrays, and functions, but ${at} is not one. Pass a JSON form, such as a string.`);
    }
    if (seen.has(value))
        throw new Error(`ctx.templateKey() cannot hash a circular value at ${at}.`);
    seen.add(value);
    for (const [key, entry] of Object.entries(value)) {
        assertSandboxIdentity(entry, Array.isArray(value) ? `${at}[${key}]` : `${at}.${key}`, seen);
    }
    seen.delete(value);
}
const IDLE_STOP_TIMEOUT_MS = 120_000;
async function withinIdleStopTimeout(stop) {
    const controller = new AbortController();
    let timer;
    const timedOut = new Promise((_resolve, reject) => {
        timer = setTimeout(() => {
            const error = new Error(`The sandbox provider did not stop the idle sandbox within ${IDLE_STOP_TIMEOUT_MS / 1000} seconds.`);
            controller.abort(error);
            reject(error);
        }, IDLE_STOP_TIMEOUT_MS);
    });
    try {
        await Promise.race([stop(controller.signal), timedOut]);
    }
    finally {
        clearTimeout(timer);
    }
}
const artifacts = new Map();
const pendingStarts = new Map();
export class AgentSandbox {
    input;
    provider;
    artifact;
    version;
    firstRefresh;
    identity;
    constructor(input) {
        this.input = input;
        this.provider = getSandboxEnvironmentRuntime(input.definition.environment);
    }
    get providerName() {
        return this.provider.providerName;
    }
    log(message) {
        this.input.log(`teve: sandbox of "${this.input.agent}" (${this.providerName}): ${message}`);
    }
    async prepare() {
        if (this.version === undefined && this.firstRefresh !== undefined)
            await this.firstRefresh;
        return this.current();
    }
    current() {
        this.artifact = this.template(this.version);
        return this.artifact;
    }
    async refreshTemplate(version, options) {
        const refresh = this.refresh(version, options?.environment);
        if (this.version === undefined && this.firstRefresh === undefined) {
            const done = () => {
                this.firstRefresh = undefined;
            };
            this.firstRefresh = refresh.then(done, done);
        }
        await refresh;
    }
    async refresh(version, environment) {
        const resolved = await version;
        const artifact = this.template(resolved, environment);
        await artifact;
        this.version = resolved;
        this.artifact = artifact;
    }
    template(version, environment) {
        const { root, agent, definition, resources } = this.input;
        const key = [root, agent, definition.revision, resources.key ?? "", version ?? ""].join("\0");
        let artifact = artifacts.get(key);
        if (artifact === undefined) {
            artifact = this.build(version, environment).catch((error) => {
                artifacts.delete(key);
                throw error;
            });
            artifacts.set(key, artifact);
        }
        return artifact;
    }
    async build(version, environment) {
        if (environment === undefined)
            return await this.provider.implementation.prepare(this.prepareContext(version));
        const builder = getSandboxEnvironmentRuntime(environment);
        if (builder.providerName !== this.provider.providerName) {
            throw new Error(`refreshTemplate() got an environment of the provider "${builder.providerName}", but the agent's sandbox uses "${this.provider.providerName}". A template is for one provider.`);
        }
        // The agent's own provider names its template, so that provider must have looked for one first. `prepare()`
        // would wait for the first refresh, which can be this one.
        if (this.identity === undefined)
            await this.current();
        return await builder.implementation.prepare(this.prepareContext(version, builder));
    }
    prepareContext(version, builder) {
        const { root, definition, resources } = this.input;
        const { providerName } = this.provider;
        const { prepare } = builder ?? this.provider;
        const own = builder === undefined;
        const remember = (identity) => {
            this.identity = identity;
        };
        const ownIdentity = () => this.identity;
        const storagePath = resolveSandboxCacheDirectory(root);
        const log = (message) => {
            if (!message.startsWith("checking ") && !message.startsWith("reusing "))
                this.log(message);
        };
        return {
            files: createSandboxProviderFiles(this.input.sandboxDir),
            isEmpty: resources.workspace.length === 0 && resources.skills.length === 0 && prepare === undefined,
            log,
            async populate(connection, options) {
                const session = createConnectionSession(connection);
                if (options?.mountedAt !== undefined && resources.path !== undefined) {
                    log("copying workspace and skills from mounted resources");
                    await copyMountedResources(session, shellQuote(options.mountedAt));
                }
                else if (resources.workspace.length > 0 || resources.skills.length > 0) {
                    log("writing workspace and skills");
                    const bytes = (file) => typeof file.content === "string" ? Buffer.from(file.content) : file.content;
                    await session.writeFiles({
                        files: [
                            ...resources.workspace.map((file) => ({
                                content: bytes(file),
                                path: session.resolvePath(file.relativePath),
                            })),
                            ...(await Promise.all(resources.skills.map(async (file) => ({
                                content: bytes(file),
                                path: await resolveSandboxModelPath({
                                    path: `${MODEL_SKILL_ROOT}/${file.relativePath}`,
                                    sandbox: session,
                                }),
                            })))),
                        ],
                    });
                }
                if (prepare === undefined)
                    return;
                log("running sandbox preparation");
                await prepare(createLoggingSandboxSession({ log, session }));
            },
            resolveProjectPath: (target) => path.resolve(root, target),
            async resourcesDirectory() {
                if (resources.key === undefined || resources.path === undefined)
                    return undefined;
                const directory = path.join(storagePath, providerName, "resources", resources.key);
                await copyDirectoryAtomically(resources.path, directory);
                return directory;
            },
            storagePath,
            templateKey(given) {
                assertSandboxIdentity(given, "identity", new WeakSet());
                if (own)
                    remember(given);
                const identity = own ? given : (ownIdentity() ?? given);
                for (const reserved of ["resources", "sourceRevision"]) {
                    if (Object.hasOwn(identity, reserved)) {
                        throw new Error(`ctx.templateKey() reserves "${reserved}": teve adds the workspace and skill files and the sandbox source revision itself. Rename that identity field.`);
                    }
                }
                const key = resources.key;
                return createSandboxProviderIdentity({
                    ...identity,
                    resources: {
                        skills: key === undefined ? undefined : `${key}:skills`,
                        workspace: key === undefined ? undefined : `${key}:workspace`,
                    },
                    sourceRevision: version === undefined ? definition.revision : `${definition.revision}\0${version}`,
                });
            },
        };
    }
    context(sessionId, turnId, caller) {
        const { root } = this.input;
        return {
            kind: "session",
            resolveProjectPath: (target) => path.resolve(root, target),
            session: {
                auth: { current: null, initiator: null },
                turn: { id: turnId, sequence: 0 },
                ...structuredClone(caller),
                id: sessionId,
            },
            storagePath: resolveSandboxCacheDirectory(root),
        };
    }
    async open(sessionId, recorded, caller) {
        const context = this.context(sessionId, "sandbox-initialization", caller);
        const artifact = await this.prepare();
        const persisted = resolvePersistedSandboxSessionState(recorded, this.provider);
        if (persisted !== null) {
            try {
                return await this.resume(context, artifact, persisted);
            }
            catch (error) {
                if (!SandboxSessionGoneError.is(error))
                    throw error;
                this.log(`the sandbox of session ${sessionId} is gone. Starting a new one without its files. ${error.message}`);
            }
        }
        const key = [this.input.root, this.input.agent, sessionId].join("\0");
        for (let pending = pendingStarts.get(key); pending !== undefined; pending = pendingStarts.get(key)) {
            const started = await pending;
            if (started !== null)
                return await this.resume(context, artifact, started);
        }
        const starting = this.start(context, artifact);
        const shared = starting.then((opened) => opened.record(), () => null);
        pendingStarts.set(key, shared);
        try {
            return await starting;
        }
        finally {
            if (pendingStarts.get(key) === shared)
                pendingStarts.delete(key);
        }
    }
    async resume(context, artifact, persisted) {
        const { provider } = this;
        if (persisted.providerName !== provider.providerName) {
            throw new SandboxSessionGoneError(`The provider "${persisted.providerName}" created this session's sandbox, but the agent now selects the provider "${provider.providerName}". teve cannot move a sandbox between providers.`);
        }
        if (persisted.stateProtocolVersion !== provider.stateProtocolVersion) {
            throw new SandboxSessionGoneError(`The session's sandbox state has protocol ${persisted.stateProtocolVersion}, and the provider "${provider.providerName}" reads protocol ${provider.stateProtocolVersion}.`);
        }
        const connection = await provider.implementation.resume(context, artifact, persisted.state);
        return await this.wrap(context, connection, persisted);
    }
    async start(context, artifact) {
        const { provider } = this;
        const { definition } = this.input;
        let opening;
        let opened;
        try {
            const selected = await runWithSandboxConstructorRuntime({
                open: async ({ environment, options }) => {
                    if (opening !== undefined) {
                        throw new Error("A sandbox definition can open only one sandbox. Call `environment.open()` once in the defineSandbox() selector and return that sandbox.");
                    }
                    if (environment !== definition.environment) {
                        throw new Error(`Sandbox "${definition.logicalPath}" opened an environment other than the one it exports as \`environment\`. Call \`open()\` on the exported environment.`);
                    }
                    opening = (async () => {
                        const result = await provider.implementation.start(context, options, artifact);
                        if (!isSandboxPreparedArtifact(result.state)) {
                            throw new Error(`Sandbox provider "${provider.providerName}" returned session state that is not JSON.`);
                        }
                        return await this.wrap(context, result.connection, {
                            generation: randomUUID(),
                            providerName: provider.providerName,
                            state: result.state,
                            stateProtocolVersion: provider.stateProtocolVersion,
                        });
                    })();
                    opened = await opening;
                    return opened.sandbox;
                },
            }, async () => definition.selector({ session: context.session }));
            if (opened === undefined || selected !== opened.sandbox) {
                throw new Error(`Sandbox "${definition.logicalPath}" must return the sandbox it opens.`);
            }
            return opened;
        }
        catch (error) {
            await opened?.close().catch(() => undefined);
            throw error;
        }
    }
    async wrap(context, connection, persisted) {
        const { provider } = this;
        // A Vercel connection renews the sandbox's timeout while a command runs. Its disposal ends the renewal.
        const dispose = sandboxConnectionDisposal(connection);
        let session;
        try {
            session = createConnectionSession(connection);
        }
        catch (error) {
            await dispose?.().catch(() => undefined);
            await connection.close?.().catch(() => undefined);
            throw error;
        }
        let closing;
        const close = () => (closing ??= (async () => {
            try {
                await dispose?.();
            }
            finally {
                await connection.close?.();
            }
        })());
        let deleted = false;
        let stopped = false;
        return {
            close,
            record: () => (deleted ? null : persisted),
            running: () => !deleted && !stopped,
            sandbox: withLifecycle(session, async (options) => {
                try {
                    await close();
                }
                finally {
                    await provider.implementation.onSessionEnd(context, persisted.state, {
                        signal: options?.signal,
                        reason: "deleted",
                    });
                    deleted = true;
                }
            }, async () => {
                try {
                    await connection.stop();
                    stopped = true;
                }
                finally {
                    await close();
                }
            }),
        };
    }
    async recordedProvider(recorded) {
        const { provider } = this;
        const state = recorded?.providerName === provider.providerName &&
            recorded.stateProtocolVersion === provider.stateProtocolVersion
            ? recorded.state
            : null;
        return await resolveRecordedSandboxProvider(provider, state, async () => await this.artifact?.catch(() => undefined));
    }
    async end(sessionId, recorded, reason) {
        const resolved = await this.recordedProvider(recorded);
        await resolved?.implementation.onSessionEnd(this.context(sessionId, "sandbox-cleanup"), resolved.state, { reason });
    }
    idleTimeoutMs(recorded) {
        const { provider } = this;
        if (provider.implementation.onSessionIdle === undefined || provider.idleTimeoutMs === false)
            return undefined;
        return recordedSandboxStopsIdle(provider, recorded) ? provider.idleTimeoutMs : undefined;
    }
    async stopIdle(sessionId, recorded) {
        const { provider } = this;
        if (provider.implementation.onSessionIdle === undefined || provider.idleTimeoutMs === false)
            return;
        const resolved = await this.recordedProvider(recorded);
        const context = this.context(sessionId, "sandbox-idle");
        await withinIdleStopTimeout(async (signal) => await resolved?.implementation.onSessionIdle?.(context, resolved.state, { signal }));
    }
}
