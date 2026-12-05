import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  defineSandboxProvider,
  SANDBOX_AGENT_ENV,
  SandboxSessionGoneError,
  type SandboxJson,
  type SandboxPrepareContext,
  type SandboxProvider,
  type SandboxProviderImplementation,
  type SandboxSessionContext,
  type WithPrepareOption,
} from "../../vendor/eve/public/sandbox/provider.js";
import {
  invalidPreparedSandboxArtifactError,
  invalidSandboxSessionStateError,
} from "../../vendor/eve/shared/sandbox-recorded-data-error.js";
import { SandboxTemplateNotProvisionedError } from "../../vendor/eve/shared/sandbox-template-error.js";
import {
  BOAT_DEFAULT_TTL_SECONDS,
  BoatClient,
  BoatError,
  normalizeBoatState,
  type BoatClientConfig,
  type BoatCreateSandboxRequest,
  type BoatMachineType,
  type BoatResumeSandboxRequest,
  type BoatSandboxInfo,
} from "./client.js";
import {
  boatSandboxIsGone,
  boatSandboxName,
  createBoatSandboxOnce,
  encodeBoatLabelValue,
  ensurePersistentBoatMachine,
  findBoatSandboxByLabels,
  requirePrivateBoatSandbox,
  validateBoatLabels,
  type BoatSandboxBindingStore,
} from "./binding.js";
import {
  BOAT_DEFAULT_WORKSPACE_ROOT,
  createBoatConnection,
  ensureBoatWorkspaceRoot,
  sanitizeBoatEnv,
  type BoatSandboxExtensions,
  type BoatSandboxSession,
} from "./connection.js";
import type { BoatComputerBackend } from "./computer.js";
import type { BoatCuaDriverOptions } from "./cua.js";
import { toBoatNetworkPolicy, type BoatSandboxNetworkPolicy } from "./network.js";

export type BoatIdlePolicy = "stop" | "keep";
export type BoatSessionEndPolicy = "delete" | "stop" | "keep";
export type BoatDeletePolicy = "delete" | "stop" | "detach";

export interface BoatSandboxBaseOptions extends BoatClientConfig {
  readonly type?: BoatMachineType;
  /** Seconds before Boat auto-archives an idle sandbox (`null` disables auto-stop). Default: 3600. */
  readonly ttlSeconds?: number | null;
  readonly environment?: string;
  /**
   * Withhold Boat account secrets/credentials from the sandbox.
   * Defaults to `true` unless `environment` is explicitly specified.
   */
  readonly noEnv?: boolean;
  /** Only with `from` and `noEnv: true`: retain third-party credential files from the snapshot. */
  readonly keepFiles?: boolean;
  /** Enable Boat background disk snapshots. Must remain `true` (default) for persistent/resumable machines. */
  readonly snapshots?: boolean;
  readonly monitoring?: boolean;
  readonly failFast?: boolean;
  /**
   * Persistent desktops default to private. Shared machines selected by key are made private. A shared
   * machine attached by ID requires explicit opt-in.
   */
  readonly visibility?: "private" | "shared";
  readonly from?: string;
  readonly setupScript?: string;
  readonly networkPolicy?: BoatSandboxNetworkPolicy;
  readonly env?: Readonly<Record<string, string>>;
  readonly labels?: Readonly<Record<string, string>>;
  readonly namespace?: string;
  readonly workspaceRoot?: string;
  readonly display?: string;
  readonly computerBackend?: BoatComputerBackend;
  readonly cuaDriver?: BoatCuaDriverOptions;
  /**
   * External atomic store mapping persistent `machineKey` values to Boat
   * sandbox IDs. It is set here and not per `open()`, because every worker
   * that resumes a session must read the same store.
   */
  readonly binding?: BoatSandboxBindingStore;
  /**
   * Action on `onSessionIdle`.
   * Defaults to `"stop"` for session sandboxes and `"keep"` for persistent (`machineKey` / `sandboxId`) machines.
   */
  readonly onIdle?: BoatIdlePolicy;
  /**
   * Action on `onSessionEnd` when a session completes, expires, or fails.
   * Defaults to `"delete"` for session sandboxes and `"keep"` for persistent (`machineKey` / `sandboxId`) machines.
   * A `machineKey` machine refuses `"delete"`.
   */
  readonly onEnd?: BoatSessionEndPolicy;
  /**
   * Explicit deletion defaults to detach for persistent machines. Only resetPersistentBoatMachine can
   * delete a machine shared by key.
   */
  readonly onDelete?: BoatDeletePolicy;
  readonly readyTimeoutMs?: number;
  readonly snapshotTimeoutMs?: number;
  readonly pollMs?: number;
  /** Maximum per-command timeout passed to Boat (1–600s). Default: 600. */
  readonly commandTimeoutSeconds?: number;
}

/** Environment options accepted by `BoatSandbox.environment(...)`. */
export type BoatSandboxEnvironmentOptions = WithPrepareOption<BoatSandboxBaseOptions, BoatSandboxSession>;

/** Per-open options accepted by `environment.open(...)` inside `defineSandbox(...)`. */
export interface BoatSandboxRuntimeOptions {
  /** Sessions using the same key share one persistent machine. Mutually exclusive with sandboxId. */
  readonly machineKey?: string;
  /**
   * Attaches an existing Boat sandbox. Its disk survives session end and explicit delete by default.
   * Mutually exclusive with machineKey.
   */
  readonly sandboxId?: string;
  readonly matchLabels?: Readonly<Record<string, string>>;
  readonly name?: string;
  readonly labels?: Readonly<Record<string, string>>;
  /**
   * Environment variables merged on top of the environment-level `env` when
   * this call creates the sandbox. Boat keeps them with the sandbox. They
   * have no effect on a sandbox that already exists.
   */
  readonly env?: Readonly<Record<string, string>>;
  readonly type?: BoatMachineType;
  readonly ttlSeconds?: number | null;
  readonly networkPolicy?: BoatSandboxNetworkPolicy;
  readonly noEnv?: boolean;
  readonly keepFiles?: boolean;
  readonly visibility?: "private" | "shared";
  readonly failFast?: boolean;
  readonly workspaceRoot?: string;
  readonly display?: string;
  readonly computerBackend?: BoatComputerBackend;
  readonly cuaDriver?: BoatCuaDriverOptions;
  readonly onIdle?: BoatIdlePolicy;
  readonly onEnd?: BoatSessionEndPolicy;
  readonly onDelete?: BoatDeletePolicy;
  /**
   * Replaces the `Idempotency-Key` that is derived from the machine's or the
   * session's labels. Every worker must pass the same value for the same sandbox.
   */
  readonly idempotencyKey?: string;
}

export type BoatSandboxPreparedArtifact = {
  readonly snapshotName?: string;
  readonly snapshotId?: string;
};

export type BoatSandboxMode = "session" | "machine" | "attached";

export type BoatSandboxSessionState = {
  readonly version: 1;
  readonly sandboxId: string;
  readonly mode: BoatSandboxMode;
  readonly persistent: boolean;
  readonly machineKey?: string;
  readonly workspaceRoot: string;
  readonly display?: string;
  readonly computerBackend?: BoatComputerBackend;
  readonly cuaSession?: string;
  /** Per-open `cuaDriver` settings. A resume in another worker has no `open()` options to read them from. */
  readonly cuaBinaryPath?: string;
  readonly cuaSocketPath?: string;
  readonly cuaMaxScreenshotBytes?: number;
  readonly visibility?: "private" | "shared";
  readonly onIdle: BoatIdlePolicy;
  readonly onEnd: BoatSessionEndPolicy;
  readonly onDelete: BoatDeletePolicy;
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseArtifact(value: SandboxJson): BoatSandboxPreparedArtifact {
  if (!isPlainRecord(value)) {
    throw invalidPreparedSandboxArtifactError("Boat sandbox");
  }
  const snapshotName = value.snapshotName;
  const snapshotId = value.snapshotId;
  if (snapshotName !== undefined && typeof snapshotName !== "string") {
    throw invalidPreparedSandboxArtifactError("Boat sandbox");
  }
  if (snapshotId !== undefined && typeof snapshotId !== "string") {
    throw invalidPreparedSandboxArtifactError("Boat sandbox");
  }
  return {
    ...(snapshotName !== undefined && { snapshotName }),
    ...(snapshotId !== undefined && { snapshotId }),
  };
}

function parseSessionState(value: SandboxJson): BoatSandboxSessionState {
  if (!isPlainRecord(value) || value.version !== 1 || typeof value.sandboxId !== "string" || !value.sandboxId) {
    throw invalidSandboxSessionStateError("Boat sandbox");
  }
  const mode = value.mode;
  if (mode !== "session" && mode !== "machine" && mode !== "attached") {
    throw invalidSandboxSessionStateError("Boat sandbox");
  }
  const onIdle = value.onIdle;
  const onEnd = value.onEnd;
  const onDelete = value.onDelete;
  if (
    (onIdle !== "stop" && onIdle !== "keep") ||
    (onEnd !== "delete" && onEnd !== "stop" && onEnd !== "keep") ||
    (onDelete !== "delete" && onDelete !== "stop" && onDelete !== "detach")
  ) {
    throw invalidSandboxSessionStateError("Boat sandbox");
  }
  const computerBackend =
    value.computerBackend === "auto" || value.computerBackend === "cua-driver" || value.computerBackend === "x11"
      ? value.computerBackend
      : undefined;
  return {
    version: 1,
    sandboxId: value.sandboxId,
    mode,
    persistent: value.persistent === true,
    ...(typeof value.machineKey === "string" && { machineKey: value.machineKey }),
    workspaceRoot: typeof value.workspaceRoot === "string" ? value.workspaceRoot : BOAT_DEFAULT_WORKSPACE_ROOT,
    ...(typeof value.display === "string" && { display: value.display }),
    ...(computerBackend !== undefined && { computerBackend }),
    ...(typeof value.cuaSession === "string" && { cuaSession: value.cuaSession }),
    ...(typeof value.cuaBinaryPath === "string" && { cuaBinaryPath: value.cuaBinaryPath }),
    ...(typeof value.cuaSocketPath === "string" && { cuaSocketPath: value.cuaSocketPath }),
    ...(typeof value.cuaMaxScreenshotBytes === "number" && { cuaMaxScreenshotBytes: value.cuaMaxScreenshotBytes }),
    ...((value.visibility === "private" || value.visibility === "shared") && { visibility: value.visibility }),
    onIdle,
    onEnd,
    onDelete,
  };
}

function cuaDriverState(cuaDriver: BoatCuaDriverOptions | undefined) {
  return {
    ...(cuaDriver?.session !== undefined && { cuaSession: cuaDriver.session }),
    ...(cuaDriver?.binaryPath !== undefined && { cuaBinaryPath: cuaDriver.binaryPath }),
    ...(cuaDriver?.socketPath !== undefined && { cuaSocketPath: cuaDriver.socketPath }),
    ...(cuaDriver?.maxScreenshotBytes !== undefined && { cuaMaxScreenshotBytes: cuaDriver.maxScreenshotBytes }),
  };
}

function sessionLabelHash(sessionId: string, namespace?: string): string {
  return createHash("sha256")
    .update(`${namespace ?? ""}\0${sessionId}`)
    .digest("hex")
    .slice(0, 32);
}

function sessionLookupLabels(sessionId: string, namespace?: string): Record<string, string> {
  return validateBoatLabels({
    "teve.session": sessionLabelHash(sessionId, namespace),
    ...(namespace ? { "teve.namespace": encodeBoatLabelValue(namespace) } : {}),
  });
}

function templateIdentityOptions(options: BoatSandboxBaseOptions): Record<string, unknown> {
  return {
    ...(options.type !== undefined && { type: options.type }),
    ...(options.from !== undefined && { from: options.from }),
    ...(options.environment !== undefined && { environment: options.environment }),
    ...(options.noEnv !== undefined && { noEnv: options.noEnv }),
    ...(options.keepFiles !== undefined && { keepFiles: options.keepFiles }),
    workspaceRoot: options.workspaceRoot ?? BOAT_DEFAULT_WORKSPACE_ROOT,
    ...(options.env !== undefined && { env: options.env }),
    ...(options.networkPolicy !== undefined && { networkPolicy: options.networkPolicy }),
    ...(options.setupScript !== undefined && { setupScript: options.setupScript }),
    version: 1,
  };
}

function buildCreateRequest(
  envOptions: BoatSandboxBaseOptions,
  runtimeOptions: Readonly<BoatSandboxRuntimeOptions> | undefined,
  from: string | undefined,
  extra: { readonly name?: string; readonly labels: Record<string, string> },
): BoatCreateSandboxRequest {
  const mergedEnv = {
    ...SANDBOX_AGENT_ENV,
    ...sanitizeBoatEnv(envOptions.env),
    ...sanitizeBoatEnv(runtimeOptions?.env),
  };
  const policy = runtimeOptions?.networkPolicy ?? envOptions.networkPolicy;

  return {
    ...(runtimeOptions?.type ?? envOptions.type ? { type: runtimeOptions?.type ?? envOptions.type } : {}),
    ...(runtimeOptions?.ttlSeconds !== undefined
      ? { ttlSeconds: runtimeOptions.ttlSeconds }
      : envOptions.ttlSeconds !== undefined
        ? { ttlSeconds: envOptions.ttlSeconds }
        : {}),
    ...(envOptions.environment !== undefined && { environment: envOptions.environment }),
    ...(runtimeOptions?.noEnv !== undefined
      ? { noEnv: runtimeOptions.noEnv }
      : envOptions.noEnv !== undefined
        ? { noEnv: envOptions.noEnv }
        : {}),
    ...(runtimeOptions?.keepFiles !== undefined
      ? { keepFiles: runtimeOptions.keepFiles }
      : envOptions.keepFiles !== undefined
        ? { keepFiles: envOptions.keepFiles }
        : {}),
    ...(envOptions.snapshots !== undefined && { snapshots: envOptions.snapshots }),
    ...(envOptions.monitoring !== undefined && { monitoring: envOptions.monitoring }),
    ...(runtimeOptions?.failFast !== undefined
      ? { failFast: runtimeOptions.failFast }
      : envOptions.failFast !== undefined
        ? { failFast: envOptions.failFast }
        : {}),
    ...(runtimeOptions?.visibility !== undefined
      ? { visibility: runtimeOptions.visibility }
      : envOptions.visibility !== undefined
        ? { visibility: envOptions.visibility }
        : {}),
    ...(from !== undefined && { from }),
    ...(envOptions.setupScript !== undefined && { setupScript: envOptions.setupScript }),
    ...(policy !== undefined && { network: toBoatNetworkPolicy(policy) }),
    ...(Object.keys(mergedEnv).length > 0 && { env: mergedEnv }),
    ...(extra.name !== undefined && { name: extra.name }),
    labels: validateBoatLabels(extra.labels),
  };
}

function buildResumeRequest(
  envOptions: BoatSandboxBaseOptions,
  runtimeOptions?: Readonly<BoatSandboxRuntimeOptions>,
): BoatResumeSandboxRequest {
  const ttlSeconds =
    runtimeOptions?.ttlSeconds !== undefined ? runtimeOptions.ttlSeconds : envOptions.ttlSeconds;
  const type = runtimeOptions?.type ?? envOptions.type;
  const failFast = runtimeOptions?.failFast ?? envOptions.failFast;
  return {
    ...(ttlSeconds !== undefined && { ttlSeconds }),
    ...(type !== undefined && { type }),
    ...(failFast !== undefined && { failFast }),
  };
}

/**
 * eve never ends the sandbox of a keyed `invokeTool` call, so this provider
 * limits how long one runs. Such a sandbox never gets `ttlSeconds: null`,
 * which turns off Boat's automatic stop.
 */
function withToolSessionRetention<Request extends { readonly ttlSeconds?: number | null }>(
  request: Request,
  toolSession: boolean,
): Request {
  return toolSession && request.ttlSeconds === null
    ? { ...request, ttlSeconds: BOAT_DEFAULT_TTL_SECONDS }
    : request;
}

function mapCreateError(error: unknown, preparedSnapshot: string | undefined): unknown {
  if (
    preparedSnapshot !== undefined &&
    error instanceof BoatError &&
    error.status === 404 &&
    error.code === "snapshot_not_found"
  ) {
    const templateError = new SandboxTemplateNotProvisionedError({
      providerName: "boat",
      reason: "Boat could not find the prepared snapshot.",
      templateKey: preparedSnapshot,
    });
    templateError.cause = error;
    return templateError;
  }
  return error;
}

export function createBoatSandboxImplementation(
  envOptions: BoatSandboxBaseOptions = {},
): SandboxProviderImplementation<
  BoatSandboxRuntimeOptions,
  BoatSandboxPreparedArtifact,
  BoatSandboxSessionState,
  BoatSandboxExtensions
> {
  const client = new BoatClient({
    apiKey: envOptions.apiKey,
    baseUrl: envOptions.baseUrl,
    org: envOptions.org,
    fetch: envOptions.fetch,
  });

  const binding: BoatSandboxBindingStore | undefined = envOptions.binding;

  /**
   * Keeps a persistent machine out of reach of the Boat organization. A
   * `machineKey` machine belongs to this adapter, so a shared one is made
   * private. A `sandboxId` is managed elsewhere, so a shared one is refused.
   */
  const enforcePrivate = async (sandbox: BoatSandboxInfo, mode: BoatSandboxMode): Promise<void> => {
    if (sandbox.visibility !== "shared") return;
    if (mode === "machine") {
      await requirePrivateBoatSandbox(client, sandbox);
      return;
    }
    throw new BoatError(
      `Boat sandbox "${sandbox.id}" is shared with its organization, so every member can open its desktop. Run "boat unshare ${sandbox.id}" as its creator, or pass visibility: "shared".`,
      409,
      { code: "sandbox_shared" },
    );
  };

  async function prepareTemplate(ctx: SandboxPrepareContext): Promise<BoatSandboxPreparedArtifact> {
    if (ctx.isEmpty) {
      return envOptions.from !== undefined ? { snapshotName: envOptions.from } : {};
    }

    const templateKey = ctx.templateKey(templateIdentityOptions(envOptions));
    const snapshotName = `teve-tpl-${templateKey.slice(0, 32)}`;

    ctx.log(`checking Boat saved snapshot "${snapshotName}"`);
    const existing = await client.getSavedSnapshot(snapshotName);
    if (existing) {
      if (existing.status === "ready") {
        ctx.log("reusing prepared sandbox template");
        return { snapshotName, ...(existing.snapshotId && { snapshotId: existing.snapshotId }) };
      }
      if (existing.status === "saving") {
        ctx.log(`waiting for in-flight Boat saved snapshot "${snapshotName}"`);
        const ready = await client.waitSavedSnapshotReady(snapshotName, {
          pollMs: envOptions.pollMs,
          timeoutMs: envOptions.snapshotTimeoutMs,
        });
        return { snapshotName, ...(ready.snapshotId && { snapshotId: ready.snapshotId }) };
      }
    }

    const workspaceRoot = envOptions.workspaceRoot ?? BOAT_DEFAULT_WORKSPACE_ROOT;
    const builderEnv = { ...SANDBOX_AGENT_ENV, ...sanitizeBoatEnv(envOptions.env) };
    ctx.log(`creating temporary Boat builder sandbox for "${snapshotName}"`);
    const builder = await client.createSandbox(
      {
        ...(envOptions.type !== undefined && { type: envOptions.type }),
        ...(envOptions.environment !== undefined && { environment: envOptions.environment }),
        ...(envOptions.noEnv !== undefined && { noEnv: envOptions.noEnv }),
        ...(envOptions.keepFiles !== undefined && { keepFiles: envOptions.keepFiles }),
        ...(envOptions.from !== undefined && { from: envOptions.from }),
        ...(envOptions.setupScript !== undefined && { setupScript: envOptions.setupScript }),
        ...(Object.keys(builderEnv).length > 0 && { env: builderEnv }),
        network: { mode: "open" },
        ttlSeconds: 3_600,
        name: `teve-tpl-${templateKey.slice(0, 12)}-${randomBytes(3).toString("hex")}`,
        labels: validateBoatLabels({
          "teve.template": templateKey.slice(0, 32),
          ...(envOptions.namespace ? { "teve.namespace": encodeBoatLabelValue(envOptions.namespace) } : {}),
        }),
      },
      { idempotencyKey: `teve-tpl-${templateKey.slice(0, 24)}-${randomUUID()}` },
    );

    try {
      await client.waitUntilReady(builder.id, {
        autoResume: false,
        pollMs: envOptions.pollMs,
        timeoutMs: envOptions.readyTimeoutMs,
      });
      await ensureBoatWorkspaceRoot(client, builder.id, workspaceRoot);
      if (envOptions.networkPolicy !== undefined) {
        await client.setNetworkPolicy(builder.id, toBoatNetworkPolicy(envOptions.networkPolicy));
      }
      const connection = createBoatConnection({
        client,
        commandTimeoutSeconds: envOptions.commandTimeoutSeconds,
        display: envOptions.display,
        env: envOptions.env,
        persistent: false,
        sandboxId: builder.id,
        workspaceRoot,
      });
      await ctx.populate(connection);

      ctx.log(`saving Boat snapshot "${snapshotName}"`);
      const saving = await client.saveSavedSnapshot(builder.id, snapshotName);
      const ready =
        saving.status === "ready"
          ? saving
          : await client.waitSavedSnapshotReady(snapshotName, {
              pollMs: envOptions.pollMs,
              timeoutMs: envOptions.snapshotTimeoutMs,
            });
      return { snapshotName, ...(ready.snapshotId && { snapshotId: ready.snapshotId }) };
    } finally {
      await client.deleteSandbox(builder.id).catch((error: unknown) => {
        ctx.log(`could not delete temporary Boat builder ${builder.id}: ${error instanceof Error ? error.message : String(error)}`);
      });
    }
  }

  return {
    toolSessions: true,

    async prepare(ctx) {
      try {
        return await prepareTemplate(ctx);
      } catch (error) {
        throw new Error(
          `Failed to prepare Boat sandbox template: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
    },

    async start(ctx, options, artifactValue) {
      const artifact = parseArtifact(artifactValue);
      const from = artifact.snapshotName ?? envOptions.from;
      // For an empty project, prepare() names the author's own `from` and saves
      // nothing. A new build cannot bring that snapshot back, so it is not a
      // prepared template.
      const preparedSnapshot = artifact.snapshotName !== envOptions.from ? artifact.snapshotName : undefined;
      if (options?.machineKey !== undefined && options?.sandboxId !== undefined) {
        throw new Error("BoatSandbox.open() accepts either `machineKey` or `sandboxId`, not both.");
      }

      const workspaceRoot = options?.workspaceRoot ?? envOptions.workspaceRoot ?? BOAT_DEFAULT_WORKSPACE_ROOT;
      const display = options?.display ?? envOptions.display;
      const computerBackend = options?.computerBackend ?? envOptions.computerBackend;
      const cuaDriver: BoatCuaDriverOptions | undefined =
        envOptions.cuaDriver || options?.cuaDriver
          ? { ...envOptions.cuaDriver, ...options?.cuaDriver }
          : undefined;
      const resumeRequest = buildResumeRequest(envOptions, options);

      if (options?.sandboxId !== undefined) {
        const sandboxId = options.sandboxId.trim();
        if (!sandboxId) {
          throw new Error("BoatSandbox.open({ sandboxId }) requires a non-empty sandboxId.");
        }
        const existing = await client.getSandbox(sandboxId);
        if (!existing || boatSandboxIsGone(existing)) {
          throw new SandboxSessionGoneError(`Boat sandbox "${sandboxId}" does not exist or is no longer usable.`);
        }
        const visibility = options.visibility ?? envOptions.visibility ?? "private";
        if (visibility === "private") await enforcePrivate(existing, "attached");
        if (normalizeBoatState(existing.state) !== "running") {
          await client.waitUntilReady(sandboxId, {
            autoResume: true,
            pollMs: envOptions.pollMs,
            resumeOptions: resumeRequest,
            timeoutMs: envOptions.readyTimeoutMs,
          });
        }
        await ensureBoatWorkspaceRoot(client, sandboxId, workspaceRoot);
        const onIdle = options.onIdle ?? envOptions.onIdle ?? "keep";
        const onEnd = options.onEnd ?? envOptions.onEnd ?? "keep";
        const onDelete = options.onDelete ?? envOptions.onDelete ?? "detach";
        return {
          connection: createBoatConnection({
            client,
            commandTimeoutSeconds: envOptions.commandTimeoutSeconds,
            computerBackend,
            cuaDriver,
            display,
            env: envOptions.env,
            persistent: true,
            sandboxId,
            workspaceRoot,
          }),
          state: {
            version: 1,
            sandboxId,
            mode: "attached",
            persistent: true,
            workspaceRoot,
            ...(display !== undefined && { display }),
            ...(computerBackend !== undefined && { computerBackend }),
            ...cuaDriverState(cuaDriver),
            visibility,
            onIdle,
            onEnd,
            onDelete,
          },
        };
      }

      if (options?.machineKey !== undefined) {
        const machineKey = options.machineKey.trim();
        if (!machineKey) {
          throw new Error("BoatSandbox.open({ machineKey }) requires a non-empty machineKey.");
        }
        const onIdle = options.onIdle ?? envOptions.onIdle ?? "keep";
        const onEnd = options.onEnd ?? envOptions.onEnd ?? "keep";
        const onDelete = options.onDelete ?? envOptions.onDelete ?? "detach";
        if (onEnd === "delete" || onDelete === "delete") {
          throw new Error(
            `BoatSandbox.open({ machineKey }) refuses ${onEnd === "delete" ? "onEnd" : "onDelete"}: "delete". Every session with this machineKey shares the machine, so one session must not delete it. Use "stop", "keep" or "detach", and delete the machine with resetPersistentBoatMachine().`,
          );
        }
        const visibility = options.visibility ?? envOptions.visibility ?? "private";
        const createReq = buildCreateRequest(envOptions, options, from, {
          name: options.name ?? boatSandboxName(machineKey, machineKey, envOptions.namespace ?? "teve"),
          labels: { ...(envOptions.labels ?? {}), ...(options.labels ?? {}) },
        });
        const ensured = await ensurePersistentBoatMachine(
          client,
          {
            binding,
            create: createReq,
            idempotencyKey: options.idempotencyKey,
            key: machineKey,
            matchLabels: options.matchLabels,
            namespace: envOptions.namespace,
            pollMs: envOptions.pollMs,
            readyTimeoutMs: envOptions.readyTimeoutMs,
            resume: resumeRequest,
            visibility,
          },
          (error) => mapCreateError(error, preparedSnapshot),
        );
        await ensureBoatWorkspaceRoot(client, ensured.sandboxId, workspaceRoot);
        return {
          connection: createBoatConnection({
            client,
            commandTimeoutSeconds: envOptions.commandTimeoutSeconds,
            computerBackend,
            cuaDriver,
            display,
            env: envOptions.env,
            machineKey,
            persistent: true,
            sandboxId: ensured.sandboxId,
            workspaceRoot,
          }),
          state: {
            version: 1,
            sandboxId: ensured.sandboxId,
            mode: "machine",
            persistent: true,
            machineKey,
            workspaceRoot,
            ...(display !== undefined && { display }),
            ...(computerBackend !== undefined && { computerBackend }),
            ...cuaDriverState(cuaDriver),
            visibility,
            onIdle,
            onEnd,
            onDelete,
          },
        };
      }

      const toolSession = ctx.kind === "tool-session";
      const sessionResumeRequest = withToolSessionRetention(resumeRequest, toolSession);
      const lookup = sessionLookupLabels(ctx.session.id, envOptions.namespace);
      let existing = await findBoatSandboxByLabels(client, lookup);
      let sandboxId: string;

      if (existing) {
        sandboxId = existing.id;
        if (normalizeBoatState(existing.state) !== "running") {
          await client.waitUntilReady(sandboxId, {
            autoResume: true,
            pollMs: envOptions.pollMs,
            resumeOptions: sessionResumeRequest,
            timeoutMs: envOptions.readyTimeoutMs,
          });
        }
      } else {
        const createReq = buildCreateRequest(envOptions, options, from, {
          name: options?.name ?? boatSandboxName("session", sessionLabelHash(ctx.session.id, envOptions.namespace), envOptions.namespace ?? "teve"),
          labels: { ...(envOptions.labels ?? {}), ...(options?.labels ?? {}), ...lookup },
        });
        // start() must return the same sandbox to every caller for this session,
        // in any process, so the key comes from the session's labels.
        const created = await createBoatSandboxOnce(
          client,
          withToolSessionRetention({ ...createReq, labels: createReq.labels ?? lookup }, toolSession),
          {
            identityLabels: lookup,
            idempotencyKey: options?.idempotencyKey,
            timeoutMs: envOptions.readyTimeoutMs,
          },
        ).catch((error: unknown) => {
          throw mapCreateError(error, preparedSnapshot);
        });
        sandboxId = created.id;
        if (normalizeBoatState(created.state) !== "running") {
          await client.waitUntilReady(sandboxId, {
            autoResume: true,
            pollMs: envOptions.pollMs,
            resumeOptions: sessionResumeRequest,
            timeoutMs: envOptions.readyTimeoutMs,
          });
        }
      }

      await ensureBoatWorkspaceRoot(client, sandboxId, workspaceRoot);
      const onIdle = options?.onIdle ?? envOptions.onIdle ?? "stop";
      const onEnd = options?.onEnd ?? envOptions.onEnd ?? "delete";
      const onDelete = options?.onDelete ?? envOptions.onDelete ?? "delete";
      return {
        connection: createBoatConnection({
          client,
          commandTimeoutSeconds: envOptions.commandTimeoutSeconds,
          computerBackend,
          cuaDriver,
          display,
          env: envOptions.env,
          persistent: onEnd !== "delete",
          sandboxId,
          workspaceRoot,
        }),
        state: {
          version: 1,
          sandboxId,
          mode: "session",
          persistent: onEnd !== "delete",
          workspaceRoot,
          ...(display !== undefined && { display }),
          ...(computerBackend !== undefined && { computerBackend }),
          ...cuaDriverState(cuaDriver),
          onIdle,
          onEnd,
          onDelete,
        },
      };
    },

    async resume(ctx, artifactValue, stateValue) {
      parseArtifact(artifactValue);
      const state = parseSessionState(stateValue);
      const machineKey = state.mode === "machine" ? state.machineKey : undefined;
      const releaseBinding = async () => {
        if (machineKey) await binding?.release?.({ key: machineKey, sandboxId: state.sandboxId });
      };

      if (machineKey && binding) {
        const boundId = await binding.get({ key: machineKey });
        if (boundId && boundId !== state.sandboxId) {
          throw new SandboxSessionGoneError(
            `Persistent Boat machine "${machineKey}" was rebound from "${state.sandboxId}" to "${boundId}".`,
          );
        }
      }

      // A sandbox is gone when it no longer exists or Boat deleted its snapshot
      // data. One that is stopped or in `error` keeps its binding, and the wait
      // below resumes it.
      const existing = await client.getSandbox(state.sandboxId);
      if (!existing || boatSandboxIsGone(existing)) {
        await releaseBinding();
        throw new SandboxSessionGoneError(`Boat sandbox "${state.sandboxId}" no longer exists or cannot resume.`);
      }
      if (state.visibility === "private") await enforcePrivate(existing, state.mode);

      if (normalizeBoatState(existing.state) !== "running") {
        try {
          await client.waitUntilReady(state.sandboxId, {
            autoResume: true,
            pollMs: envOptions.pollMs,
            resumeOptions: withToolSessionRetention(
              buildResumeRequest(envOptions),
              ctx.kind === "tool-session" && state.mode === "session",
            ),
            timeoutMs: envOptions.readyTimeoutMs,
          });
        } catch (error) {
          if (
            error instanceof BoatError &&
            (error.status === 404 || error.code === "sandbox_gone" || error.code === "snapshot_data_expired")
          ) {
            await releaseBinding();
            throw new SandboxSessionGoneError(`Boat sandbox "${state.sandboxId}" can no longer be resumed.`);
          }
          throw error;
        }
      }

      await ensureBoatWorkspaceRoot(client, state.sandboxId, state.workspaceRoot);
      const resumeCuaDriver: BoatCuaDriverOptions = {
        ...envOptions.cuaDriver,
        ...(state.cuaSession !== undefined && { session: state.cuaSession }),
        ...(state.cuaBinaryPath !== undefined && { binaryPath: state.cuaBinaryPath }),
        ...(state.cuaSocketPath !== undefined && { socketPath: state.cuaSocketPath }),
        ...(state.cuaMaxScreenshotBytes !== undefined && { maxScreenshotBytes: state.cuaMaxScreenshotBytes }),
      };
      return createBoatConnection({
        client,
        commandTimeoutSeconds: envOptions.commandTimeoutSeconds,
        computerBackend: state.computerBackend ?? envOptions.computerBackend,
        cuaDriver: Object.keys(resumeCuaDriver).length > 0 ? resumeCuaDriver : undefined,
        display: state.display ?? envOptions.display,
        env: envOptions.env,
        machineKey: state.machineKey,
        persistent: state.persistent,
        sandboxId: state.sandboxId,
        workspaceRoot: state.workspaceRoot,
      });
    },

    async onSessionIdle(ctx, stateValue, { signal }) {
      if (stateValue !== null) {
        const state = parseSessionState(stateValue);
        if (state.onIdle === "keep") return;
        await client.stopSandbox(state.sandboxId, {}, { signal });
        return;
      }

      if (envOptions.onIdle === "keep") return;
      const existing = await findBoatSandboxByLabels(
        client,
        sessionLookupLabels(ctx.session.id, envOptions.namespace),
        { signal },
      );
      if (!existing) return;
      await client.stopSandbox(existing.id, {}, { signal });
    },

    async onSessionEnd(ctx, stateValue, { reason, signal }) {
      if (stateValue !== null) {
        const state = parseSessionState(stateValue);
        const action = reason === "deleted" ? state.onDelete : state.onEnd;
        if (action === "keep" || action === "detach") return;
        if (action === "stop") {
          await client.stopSandbox(state.sandboxId, {}, { signal });
          return;
        }
        // Every session of a machineKey shares its machine, so no session deletes
        // it. start() refuses the policy, and this also covers recorded state.
        if (state.mode === "machine") return;
        await client.deleteSandbox(state.sandboxId, { signal });
        return;
      }

      // Session ended without recording state (e.g. failed mid-start). Only
      // clean up session-scoped sandboxes matching this session's label.
      const fallbackAction = reason === "deleted" ? (envOptions.onDelete ?? "delete") : (envOptions.onEnd ?? "delete");
      if (fallbackAction === "keep" || fallbackAction === "detach") return;
      const existing = await findBoatSandboxByLabels(
        client,
        sessionLookupLabels(ctx.session.id, envOptions.namespace),
        { signal },
      );
      if (!existing) return;
      if (fallbackAction === "stop") {
        await client.stopSandbox(existing.id, {}, { signal });
      } else {
        await client.deleteSandbox(existing.id, { signal });
      }
    },
  };
}

/** Defines a Boat sandbox provider (optionally overriding defaults for testing or multi-org hosts). */
export function defineBoatSandboxProvider(
  defaults: BoatSandboxBaseOptions = {},
): SandboxProvider<BoatSandboxEnvironmentOptions | undefined, BoatSandboxRuntimeOptions | undefined, BoatSandboxSession> {
  return defineSandboxProvider({
    name: "boat",
    stateProtocolVersion: 1,
    environment: (options: BoatSandboxBaseOptions) =>
      createBoatSandboxImplementation({ ...defaults, ...options }),
  });
}

/**
 * Sandbox provider backed by Boat (`boat.dev`) persistent Ubuntu VMs with
 * built-in X11 desktop streaming and computer-use capabilities.
 */
export const BoatSandbox: SandboxProvider<
  BoatSandboxEnvironmentOptions | undefined,
  BoatSandboxRuntimeOptions | undefined,
  BoatSandboxSession
> = defineBoatSandboxProvider();
