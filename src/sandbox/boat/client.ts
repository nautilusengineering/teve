import { setTimeout as pause } from "node:timers/promises";

export const BOAT_DEFAULT_BASE_URL = "https://boat.dev/api/v1";
/** Default Boat auto-archive idle TTL (1 hour). Boat snapshots disk on archive. */
export const BOAT_DEFAULT_TTL_SECONDS = 3_600;
/** Direct `/files` read/write limit enforced by Boat Public API v1 (5 MiB). */
export const BOAT_DIRECT_FILE_MAX_BYTES = 5 * 1024 * 1024;
/** Most output `execCommand` keeps per stream. Boat keeps 8 MiB per stream for a waiting command. */
export const BOAT_COMMAND_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
/** Default upper bound when downloading binary artifacts such as screenshots. */
export const BOAT_DEFAULT_MAX_ARTIFACT_BYTES = 8 * 1024 * 1024;

export type BoatMachineType = "small" | "default" | "large" | "xlarge";

/**
 * `error` is a failed start or a machine Boat lost contact with. Its disk and
 * snapshots remain, and a resume brings it back. `uncreated` is a sandbox that
 * no longer exists.
 */
export type BoatLifecycleState = "starting" | "running" | "stopping" | "stopped" | "error" | "uncreated";

export interface BoatClientConfig {
  readonly apiKey?: string;
  readonly baseUrl?: string;
  readonly org?: string;
  readonly fetch?: typeof fetch;
}

export interface BoatRequestOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface BoatSandboxNetworkInfo {
  readonly mode: "open" | "deny" | "allow";
  readonly allow: readonly string[];
  readonly status: "enforced" | "pending" | "none";
  readonly inbound?: "open" | "boat-only";
  readonly inboundAllow?: readonly string[];
  readonly pendingReason?: "host" | "transfer";
  readonly apiBound?: boolean | null;
  readonly source?: "environment" | "sandbox" | "default";
  readonly updatedAt: string | null;
}

export interface BoatNetworkPolicyRequest {
  readonly mode?: "open" | "deny" | "allow" | "environment";
  readonly allow?: readonly string[];
  readonly inbound?: "open" | "boat-only";
  readonly inboundAllow?: readonly string[];
  readonly inboundAllowAdd?: readonly string[];
}

export interface BoatSandboxInfo {
  readonly id: string;
  readonly name?: string;
  readonly state: string;
  readonly type?: string;
  readonly labels?: Readonly<Record<string, string>>;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly network?: BoatSandboxNetworkInfo;
  readonly error?: string | null;
  /** `shared`: every organization member can use it. `null` for a personal sandbox, which is always private. */
  readonly visibility?: "shared" | "private" | null;
  /** When Boat deleted the stopped sandbox's snapshot data. A resume then fails. */
  readonly dataExpiredAt?: string | null;
  /** What this API key may do. `view`: a teammate's private sandbox, which it can see and not use. */
  readonly access?: "owner" | "use" | "view";
}

export interface BoatCreateSandboxRequest {
  readonly type?: BoatMachineType;
  readonly ttlSeconds?: number | null;
  readonly labels?: Readonly<Record<string, string>>;
  readonly env?: Readonly<Record<string, string>>;
  readonly environment?: string;
  readonly noEnv?: boolean;
  readonly keepFiles?: boolean;
  readonly snapshots?: boolean;
  readonly monitoring?: boolean;
  readonly network?: BoatNetworkPolicyRequest;
  readonly failFast?: boolean;
  readonly setupScript?: string;
  readonly name?: string;
  readonly visibility?: "private" | "shared";
  readonly org?: string;
  readonly from?: string;
}

export interface BoatResumeSandboxRequest {
  readonly failFast?: boolean;
  readonly type?: BoatMachineType;
  readonly env?: Readonly<Record<string, string>>;
  readonly environment?: string;
  readonly noEnv?: boolean;
  readonly keepFiles?: boolean;
  readonly ttlSeconds?: number | null;
}

export interface BoatForkSandboxRequest {
  readonly labels?: Readonly<Record<string, string>>;
  readonly failFast?: boolean;
  readonly monitoring?: boolean;
  readonly network?: BoatNetworkPolicyRequest;
  readonly env?: Readonly<Record<string, string>>;
  readonly noEnv?: boolean;
  readonly type?: BoatMachineType;
  readonly ttlSeconds?: number | null;
  readonly name?: string;
}

export interface BoatCommandRequest {
  readonly command: string;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly stdin?: string;
  readonly user?: string;
  readonly timeoutSeconds?: number;
  readonly detached?: boolean;
  readonly stream?: boolean;
}

export interface BoatCommandResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly signal?: string | null;
  readonly oomKilled?: boolean;
  readonly outputTruncated?: boolean;
}

export interface BoatDetachedCommand {
  readonly processId: string;
  readonly pid?: number;
  readonly commandId?: string;
}

export interface BoatCommandStatus {
  readonly processId: string;
  readonly status: "running" | "exited" | "lost" | string;
  readonly exitCode: number | null;
  readonly signal?: string | null;
  readonly timedOut: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutNextOffset?: number;
  readonly stderrNextOffset?: number;
  readonly more?: boolean;
  readonly outputTruncated?: boolean;
}

export type BoatCommandAttachFrame =
  | {
      readonly type: "attached";
      readonly processId?: number;
      readonly stdoutOffset?: number;
      readonly stderrOffset?: number;
    }
  | {
      readonly type: "stdout" | "stderr";
      readonly data: string;
      readonly nextOffset?: number;
    }
  | { readonly type: "heartbeat" }
  | {
      readonly type: "exit";
      readonly status?: "running" | "exited" | "lost";
      readonly exitCode?: number | null;
      readonly signal?: string | null;
      readonly stdoutOffset?: number;
      readonly stderrOffset?: number;
    }
  | {
      readonly type: "reconnect";
      readonly stdoutOffset?: number;
      readonly stderrOffset?: number;
    }
  | {
      readonly type: "error";
      readonly error?: string;
      readonly message?: string;
      readonly stdoutOffset?: number;
      readonly stderrOffset?: number;
    };

export interface BoatDesktopUrlOptions extends BoatRequestOptions {
  readonly vnc?: boolean;
  readonly publicAccess?: boolean;
  readonly theme?: "light" | "dark";
  readonly pollMs?: number;
}

export interface BoatDesktopUrl {
  readonly desktopUrl: string;
  readonly mode: string;
}

export interface BoatHostPortOptions extends BoatRequestOptions {
  readonly port: number;
  readonly public?: boolean;
  readonly localhost?: boolean;
  readonly title?: string;
}

export interface BoatHostedPort {
  readonly port: number;
  readonly url: string;
  readonly access: "private" | "public" | string;
  readonly isProtected: boolean;
  readonly localhost: boolean;
}

export interface BoatSavedSnapshot {
  readonly name: string;
  readonly status: "saving" | "ready" | "failed" | string;
  readonly error?: string;
  readonly sourceSandboxId?: string;
  readonly snapshotId?: string;
  readonly type?: string;
  readonly sizeBytes?: number;
  readonly createdAt?: string;
}

export interface BoatSignedFileUrl {
  readonly url: string;
  readonly method: "GET" | "PUT";
  readonly path: string;
  readonly expiresAt?: string;
}

export class BoatError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly retryable?: boolean;

  constructor(message: string, status: number, options?: { readonly code?: string; readonly retryable?: boolean; readonly cause?: unknown }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = "BoatError";
    this.status = status;
    this.code = options?.code;
    this.retryable = options?.retryable;
  }
}

export function boatApiKey(env: Readonly<Record<string, string | undefined>> = process.env): string | undefined {
  const key = env.BOAT_API_KEY?.trim();
  return key || undefined;
}

export function boatConfigured(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return Boolean(boatApiKey(env));
}

export function boatBaseUrl(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const custom = env.BOAT_API_BASE_URL?.trim().replace(/\/+$/, "");
  return custom || BOAT_DEFAULT_BASE_URL;
}

/** Maps Boat status to its lifecycle. Recoverable states retain the existing machine binding. */
export function normalizeBoatState(rawState: string | undefined): BoatLifecycleState {
  switch (rawState?.toLowerCase()) {
    case "ready":
    case "idle":
    case "running":
      return "running";
    case "archiving":
    case "stopping":
      return "stopping";
    case "archived":
    case "stopped":
      return "stopped";
    case "error":
    case "failed":
      return "error";
    case "cancelled":
    case "canceled":
    case "deleted":
      return "uncreated";
    default:
      return "starting";
  }
}

export function isBoatNotFoundError(error: unknown): boolean {
  if (!(error instanceof BoatError)) return false;
  if (error.status === 404 || error.status === 410) return true;
  if (error.status === 400) {
    const code = error.code?.toLowerCase() ?? "";
    if (code === "file_not_found" || code === "not_found" || code === "enoent") return true;
    if (/directory|eisdir/i.test(error.message)) return false;
    return /\b(enoent|no such file|not found|does not exist)\b/i.test(error.message);
  }
  return false;
}

export function isBoatInvalidPathError(error: unknown): boolean {
  if (!(error instanceof BoatError) || error.status !== 400) return false;
  const code = error.code?.toLowerCase() ?? "";
  return code === "invalid_path" || /must resolve under|invalid path/i.test(error.message);
}

export function isBoatDirectoryError(error: unknown): boolean {
  if (!(error instanceof BoatError) || error.status !== 400) return false;
  const code = error.code?.toLowerCase() ?? "";
  return code === "is_directory" || code === "eisdir" || /\b(eisdir|is a directory)\b/i.test(error.message);
}

export function isBoatTransientRetryableError(error: unknown): boolean {
  if (!(error instanceof BoatError)) return false;
  if (error.retryable === true) return true;
  const code = error.code?.toLowerCase() ?? "";
  return (
    error.status === 409 &&
    (code === "sandbox_starting" || code === "sandbox_restoring" || code === "sandbox_not_ready" || code === "restoring")
  );
}

function combineSignals(parent: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timer = AbortSignal.timeout(timeoutMs);
  return parent ? AbortSignal.any([parent, timer]) : timer;
}

function parseErrorEnvelope(body: unknown, status: number): {
  readonly message: string;
  readonly code?: string;
  readonly retryable?: boolean;
} {
  if (body && typeof body === "object") {
    const obj = body as Record<string, unknown>;
    const topCode = typeof obj.code === "string" ? obj.code : undefined;
    const retryable = typeof obj.retryable === "boolean" ? obj.retryable : undefined;
    const err = obj.error;
    if (typeof err === "string" && err.trim()) {
      return {
        message: typeof obj.message === "string" && obj.message.trim() ? obj.message.trim() : err.trim(),
        code: topCode ?? err.trim(),
        retryable,
      };
    }
    if (err && typeof err === "object") {
      const nested = err as Record<string, unknown>;
      const nestedCode = typeof nested.code === "string" ? nested.code : topCode;
      const nestedRetryable = typeof nested.retryable === "boolean" ? nested.retryable : retryable;
      if (typeof nested.message === "string" && nested.message.trim()) {
        return { message: nested.message.trim(), code: nestedCode, retryable: nestedRetryable };
      }
    }
    if (typeof obj.message === "string" && obj.message.trim()) {
      return { message: obj.message.trim(), code: topCode, retryable };
    }
  }
  return { message: `Boat API request failed with status ${status}.` };
}

function parseSandboxInfo(payload: unknown): BoatSandboxInfo | null {
  if (!payload || typeof payload !== "object") return null;
  const obj = payload as Record<string, unknown>;
  const candidate =
    obj.sandbox && typeof obj.sandbox === "object" ? (obj.sandbox as Record<string, unknown>) : obj;
  if (typeof candidate.id !== "string" || !candidate.id) return null;
  return {
    id: candidate.id,
    name: typeof candidate.name === "string" ? candidate.name : undefined,
    state: typeof candidate.state === "string" ? candidate.state : "unknown",
    type: typeof candidate.type === "string" ? candidate.type : undefined,
    labels:
      candidate.labels && typeof candidate.labels === "object"
        ? (candidate.labels as Record<string, string>)
        : undefined,
    createdAt: typeof candidate.createdAt === "string" ? candidate.createdAt : undefined,
    updatedAt: typeof candidate.updatedAt === "string" ? candidate.updatedAt : undefined,
    network:
      candidate.network && typeof candidate.network === "object"
        ? (candidate.network as BoatSandboxNetworkInfo)
        : undefined,
    ...(typeof candidate.error === "string" && candidate.error && { error: candidate.error }),
    ...((candidate.visibility === "shared" || candidate.visibility === "private") && {
      visibility: candidate.visibility,
    }),
    ...(typeof candidate.dataExpiredAt === "string" && { dataExpiredAt: candidate.dataExpiredAt }),
    ...((candidate.access === "owner" || candidate.access === "use" || candidate.access === "view") && {
      access: candidate.access,
    }),
  };
}

function parseSavedSnapshot(payload: unknown): BoatSavedSnapshot | null {
  if (!payload || typeof payload !== "object") return null;
  const obj = payload as Record<string, unknown>;
  const candidate =
    obj.snapshot && typeof obj.snapshot === "object" ? (obj.snapshot as Record<string, unknown>) : obj;
  if (typeof candidate.name !== "string" || !candidate.name) return null;
  return {
    name: candidate.name,
    status: typeof candidate.status === "string" ? candidate.status : "unknown",
    error: typeof candidate.error === "string" ? candidate.error : undefined,
    sourceSandboxId: typeof candidate.sourceSandboxId === "string" ? candidate.sourceSandboxId : undefined,
    snapshotId: typeof candidate.snapshotId === "string" ? candidate.snapshotId : undefined,
    type: typeof candidate.type === "string" ? candidate.type : undefined,
    sizeBytes: typeof candidate.sizeBytes === "number" ? candidate.sizeBytes : undefined,
    createdAt: typeof candidate.createdAt === "string" ? candidate.createdAt : undefined,
  };
}

function parseCommandFields(payload: Record<string, unknown>, fallbackProcessId?: string) {
  const inner =
    payload.result && typeof payload.result === "object"
      ? (payload.result as Record<string, unknown>)
      : payload;
  const stdout = typeof inner.stdout === "string" ? inner.stdout : "";
  const stderr = typeof inner.stderr === "string" ? inner.stderr : "";
  const exitCode =
    typeof inner.exitCode === "number"
      ? inner.exitCode
      : typeof inner.exit_code === "number"
        ? inner.exit_code
        : null;
  const timedOut = inner.timedOut === true || inner.timed_out === true;
  const status = typeof inner.status === "string" ? inner.status : undefined;
  const signal = typeof inner.signal === "string" ? inner.signal : null;
  const oomKilled = inner.oomKilled === true;
  const rawProcess = inner.processId ?? inner.process_id ?? payload.processId ?? fallbackProcessId;
  const processId =
    typeof rawProcess === "string" || typeof rawProcess === "number" ? String(rawProcess) : undefined;
  const pid = typeof inner.pid === "number" ? inner.pid : typeof payload.pid === "number" ? payload.pid : undefined;
  const stdoutNextOffset = typeof inner.stdoutNextOffset === "number" ? inner.stdoutNextOffset : undefined;
  const stderrNextOffset = typeof inner.stderrNextOffset === "number" ? inner.stderrNextOffset : undefined;
  const more = typeof inner.more === "boolean" ? inner.more : undefined;
  const running = typeof inner.running === "boolean" ? inner.running : undefined;
  const outputTruncated = inner.stdoutTruncated === true || inner.stderrTruncated === true;
  const commandId =
    typeof inner.commandId === "string"
      ? inner.commandId
      : typeof payload.commandId === "string"
        ? payload.commandId
        : undefined;
  return {
    commandId,
    exitCode,
    more,
    oomKilled,
    outputTruncated,
    pid,
    processId,
    running,
    signal,
    status,
    stderr,
    stderrNextOffset,
    stdout,
    stdoutNextOffset,
    timedOut,
  };
}

export class BoatClient {
  private readonly configuredApiKey?: string;
  private readonly configuredBaseUrl?: string;
  private readonly configuredOrg?: string;
  private readonly fetcher: typeof fetch;

  constructor(config: BoatClientConfig = {}) {
    this.configuredApiKey = config.apiKey?.trim() || undefined;
    this.configuredBaseUrl = config.baseUrl?.trim().replace(/\/+$/, "") || undefined;
    this.configuredOrg = config.org?.trim() || undefined;
    this.fetcher = config.fetch ?? globalThis.fetch;
  }

  private resolveAuth() {
    const apiKey = this.configuredApiKey ?? boatApiKey();
    if (!apiKey) {
      throw new BoatError("Boat sandbox is not configured (BOAT_API_KEY is missing).", 503, {
        code: "unconfigured",
      });
    }
    const baseUrl = this.configuredBaseUrl ?? boatBaseUrl();
    return { apiKey, baseUrl };
  }

  private baseHeaders(apiKey: string, extra?: Record<string, string>): Record<string, string> {
    return {
      Authorization: `Bearer ${apiKey}`,
      ...(this.configuredOrg !== undefined && { "X-Boat-Org": this.configuredOrg }),
      ...extra,
    };
  }

  async requestJson<T>(
    method: string,
    route: string,
    options: BoatRequestOptions & {
      readonly body?: unknown;
      readonly headers?: Record<string, string>;
      readonly allowStatuses?: readonly number[];
    } = {},
  ): Promise<{ readonly status: number; readonly data: T }> {
    const { apiKey, baseUrl } = this.resolveAuth();
    const hasBody = options.body !== undefined;
    const response = await this.fetcher(`${baseUrl}${route}`, {
      method,
      headers: this.baseHeaders(apiKey, {
        Accept: "application/json",
        ...(hasBody && { "Content-Type": "application/json" }),
        ...options.headers,
      }),
      ...(hasBody && { body: JSON.stringify(options.body) }),
      signal: combineSignals(options.signal, options.timeoutMs ?? 30_000),
    });

    const text = await response.text().catch(() => "");
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { message: text.slice(0, 300) };
      }
    }

    if (!response.ok && !options.allowStatuses?.includes(response.status)) {
      const { message, code, retryable } = parseErrorEnvelope(parsed, response.status);
      throw new BoatError(message, response.status, { code, retryable });
    }
    return { status: response.status, data: parsed as T };
  }

  async getSandbox(sandboxId: string, options: BoatRequestOptions = {}): Promise<BoatSandboxInfo | null> {
    const { status, data } = await this.requestJson<unknown>(
      "GET",
      `/sandboxes/${encodeURIComponent(sandboxId)}`,
      { ...options, allowStatuses: [404, 410] },
    );
    if (status === 404 || status === 410) return null;
    return parseSandboxInfo(data);
  }

  async listSandboxes(
    params: {
      readonly labels?: Readonly<Record<string, string>>;
      readonly state?: string;
      readonly name?: string;
      readonly namePrefix?: string;
      readonly limit?: number;
      readonly cursor?: string;
    } = {},
    options: BoatRequestOptions = {},
  ): Promise<BoatSandboxInfo[]> {
    const query = new URLSearchParams();
    if (params.labels) {
      for (const [key, value] of Object.entries(params.labels)) {
        query.append("label", `${key}=${value}`);
      }
    }
    if (params.state) query.set("state", params.state);
    if (params.name) query.set("name", params.name);
    if (params.namePrefix) query.set("namePrefix", params.namePrefix);
    if (params.limit !== undefined) query.set("limit", String(params.limit));
    if (params.cursor) query.set("cursor", params.cursor);

    const qs = query.toString();
    const { data } = await this.requestJson<unknown>("GET", `/sandboxes${qs ? `?${qs}` : ""}`, options);
    const list = Array.isArray(data)
      ? data
      : data && typeof data === "object" && Array.isArray((data as { sandboxes?: unknown }).sandboxes)
        ? ((data as { sandboxes: unknown[] }).sandboxes ?? [])
        : [];
    return list.map(parseSandboxInfo).filter((sandbox): sandbox is BoatSandboxInfo => sandbox !== null);
  }

  async createSandbox(
    request: BoatCreateSandboxRequest,
    options: BoatRequestOptions & { readonly idempotencyKey?: string } = {},
  ): Promise<BoatSandboxInfo> {
    // Default `noEnv: true` unless caller explicitly specified `noEnv` or a named Boat `environment`.
    const effectiveNoEnv =
      request.noEnv !== undefined ? request.noEnv : request.environment !== undefined ? undefined : true;
    const body: Record<string, unknown> = {
      ...request,
      ...(effectiveNoEnv !== undefined && { noEnv: effectiveNoEnv }),
      ...(request.ttlSeconds === undefined && { ttlSeconds: BOAT_DEFAULT_TTL_SECONDS }),
      ...(this.configuredOrg !== undefined && request.org === undefined && { org: this.configuredOrg }),
    };

    const { data } = await this.requestJson<unknown>("POST", "/sandboxes", {
      ...options,
      timeoutMs: options.timeoutMs ?? 60_000,
      headers: {
        ...(options.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : {}),
      },
      body,
    });
    const sandbox = parseSandboxInfo(data);
    if (!sandbox) {
      throw new BoatError("Boat did not return a sandbox ID.", 502);
    }
    return sandbox;
  }

  async resumeSandbox(
    sandboxId: string,
    request: BoatResumeSandboxRequest = {},
    options: BoatRequestOptions = {},
  ): Promise<BoatSandboxInfo> {
    const { data } = await this.requestJson<unknown>(
      "POST",
      `/sandboxes/${encodeURIComponent(sandboxId)}/resume`,
      { ...options, body: request },
    );
    return parseSandboxInfo(data) ?? { id: sandboxId, state: "starting" };
  }

  async stopSandbox(
    sandboxId: string,
    request: { readonly force?: boolean } = {},
    options: BoatRequestOptions = {},
  ): Promise<BoatSandboxInfo | null> {
    const { status, data } = await this.requestJson<unknown>(
      "POST",
      `/sandboxes/${encodeURIComponent(sandboxId)}/stop`,
      { ...options, body: request, allowStatuses: [404, 409, 410] },
    );
    if (status === 404 || status === 410) return null;
    return parseSandboxInfo(data) ?? { id: sandboxId, state: status === 200 ? "archived" : "archiving" };
  }

  async deleteSandbox(sandboxId: string, options: BoatRequestOptions = {}): Promise<void> {
    await this.requestJson<unknown>("DELETE", `/sandboxes/${encodeURIComponent(sandboxId)}`, {
      ...options,
      headers: {
        "X-Ascii-Confirm-Delete": sandboxId,
      },
      allowStatuses: [404, 410],
    });
  }

  /**
   * Makes an organization sandbox private at once, so only its creator can
   * use it. Only the creator may call it. A no-op on a private sandbox.
   */
  async unshareSandbox(sandboxId: string, options: BoatRequestOptions = {}): Promise<void> {
    await this.requestJson<unknown>("POST", `/sandboxes/${encodeURIComponent(sandboxId)}/unshare`, {
      ...options,
      body: {},
    });
  }

  async forkSandbox(
    sandboxId: string,
    request: BoatForkSandboxRequest = {},
    options: BoatRequestOptions = {},
  ): Promise<BoatSandboxInfo> {
    const { data } = await this.requestJson<unknown>(
      "POST",
      `/sandboxes/${encodeURIComponent(sandboxId)}/fork`,
      { ...options, body: request },
    );
    const sandbox = parseSandboxInfo(data);
    if (!sandbox) {
      throw new BoatError("Boat did not return a forked sandbox ID.", 502);
    }
    return sandbox;
  }

  async recoverSandbox(sandboxId: string, options: BoatRequestOptions = {}): Promise<BoatSandboxInfo> {
    const { data } = await this.requestJson<unknown>(
      "POST",
      `/sandboxes/${encodeURIComponent(sandboxId)}/recover`,
      { ...options, body: {} },
    );
    return parseSandboxInfo(data) ?? { id: sandboxId, state: "starting" };
  }

  /**
   * Polls until `sandboxId` reaches `running`. With `autoResume`, resumes it
   * once when it is stopped or in `error`. Boat brings an errored sandbox back
   * from its newest snapshot, so writes after that snapshot are lost.
   */
  async waitUntilReady(
    sandboxId: string,
    options: BoatRequestOptions & {
      readonly pollMs?: number;
      readonly autoResume?: boolean;
      readonly resumeOptions?: BoatResumeSandboxRequest;
    } = {},
  ): Promise<BoatSandboxInfo> {
    const timeoutMs = options.timeoutMs ?? 90_000;
    const pollMs = options.pollMs ?? 1_500;
    const autoResume = options.autoResume ?? true;
    const deadline = Date.now() + timeoutMs;
    let resumed = false;
    let errorReadsAfterResume = 0;

    for (;;) {
      options.signal?.throwIfAborted();
      const sandbox = await this.getSandbox(sandboxId, { signal: options.signal });
      if (!sandbox) {
        throw new BoatError(`Boat sandbox ${sandboxId} was not found.`, 404, { code: "not_found" });
      }
      const bucket = normalizeBoatState(sandbox.state);
      if (bucket === "running") return sandbox;
      if (bucket === "uncreated") {
        throw new BoatError(`Boat sandbox ${sandboxId} is in terminal state "${sandbox.state}".`, 409, {
          code: "sandbox_gone",
        });
      }
      if (bucket === "stopped" || bucket === "error") {
        const reason = sandbox.error ? `: ${sandbox.error}` : "";
        if (!autoResume) {
          throw new BoatError(`Boat sandbox ${sandboxId} is ${bucket} (${sandbox.state})${reason}.`, 409, {
            code: bucket === "error" ? "sandbox_error" : "sandbox_stopped",
          });
        }
        if (bucket === "error" && resumed && ++errorReadsAfterResume >= 3) {
          throw new BoatError(
            `Boat sandbox ${sandboxId} is in error and a resume did not bring it back${reason}. Its disk and snapshots remain.`,
            409,
            { code: "sandbox_error" },
          );
        }
        if (!resumed) {
          resumed = true;
          await this.resumeSandbox(sandboxId, options.resumeOptions ?? {}, { signal: options.signal });
        }
      }
      if (Date.now() >= deadline) {
        throw new BoatError(`Timed out waiting for Boat sandbox ${sandboxId} (${sandbox.state}).`, 504, {
          code: "timeout",
        });
      }
      await pause(Math.min(pollMs, Math.max(50, deadline - Date.now())), undefined, {
        signal: options.signal,
      });
    }
  }

  /**
   * Mints a fresh secret-bearing live desktop / noVNC URL.
   * Never log or persist the returned `desktopUrl`: it carries a secret `_token`.
   */
  async mintDesktopUrl(sandboxId: string, options: BoatDesktopUrlOptions = {}): Promise<BoatDesktopUrl> {
    const timeoutMs = options.timeoutMs ?? 45_000;
    const pollMs = options.pollMs ?? 1_500;
    const deadline = Date.now() + timeoutMs;
    const preferVnc = options.vnc ?? true;
    const buildRoute = (withVnc: boolean) => {
      const query = new URLSearchParams();
      if (withVnc) query.set("vnc", "1");
      if (options.theme) query.set("theme", options.theme);
      const qs = query.toString();
      return `/sandboxes/${encodeURIComponent(sandboxId)}/desktop${qs ? `?${qs}` : ""}`;
    };
    let route = buildRoute(preferVnc);
    let triedFallback = !preferVnc;
    const body = options.publicAccess !== undefined ? { publicAccess: options.publicAccess } : {};

    for (;;) {
      options.signal?.throwIfAborted();
      const { status, data } = await this.requestJson<{
        desktopUrl?: string;
        url?: string;
        mode?: string;
        provisioning?: boolean;
      }>("POST", route, {
        signal: options.signal,
        body,
        allowStatuses: [202, 400, 404, 501],
      });

      if ((status === 400 || status === 404 || status === 501) && !triedFallback) {
        triedFallback = true;
        route = buildRoute(false);
        continue;
      }

      if (status >= 400) {
        const { message, code } = parseErrorEnvelope(data, status);
        throw new BoatError(message, status, { code });
      }

      const rawUrl =
        typeof data?.desktopUrl === "string" && data.desktopUrl
          ? data.desktopUrl
          : typeof data?.url === "string" && data.url
            ? data.url
            : undefined;

      if (rawUrl) {
        let parsed: URL;
        try {
          parsed = new URL(rawUrl);
        } catch {
          throw new BoatError("Boat returned an invalid desktop URL.", 502);
        }
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
          throw new BoatError("Boat returned an unsupported desktop URL.", 502);
        }
        return {
          desktopUrl: parsed.href,
          mode: typeof data?.mode === "string" ? data.mode : preferVnc && !triedFallback ? "vnc" : "desktop",
        };
      }

      if (Date.now() >= deadline) {
        throw new BoatError("Timed out provisioning the live desktop viewer.", 504, { code: "timeout" });
      }
      await pause(Math.min(pollMs, Math.max(50, deadline - Date.now())), undefined, {
        signal: options.signal,
      });
    }
  }

  async hostPort(sandboxId: string, options: BoatHostPortOptions): Promise<BoatHostedPort> {
    const { data } = await this.requestJson<{
      port?: number;
      url?: string;
      access?: string;
      isProtected?: boolean;
      localhost?: boolean;
    }>("POST", `/sandboxes/${encodeURIComponent(sandboxId)}/host`, {
      signal: options.signal,
      timeoutMs: options.timeoutMs ?? 60_000,
      body: {
        port: options.port,
        ...(options.public !== undefined && { public: options.public }),
        ...(options.localhost !== undefined && { localhost: options.localhost }),
        ...(options.title !== undefined && { title: options.title }),
      },
    });
    if (typeof data?.url !== "string" || !data.url) {
      throw new BoatError("Boat did not return a hosted port URL.", 502);
    }
    return {
      port: typeof data.port === "number" ? data.port : options.port,
      url: data.url,
      access: typeof data.access === "string" ? data.access : options.public ? "public" : "private",
      isProtected: typeof data.isProtected === "boolean" ? data.isProtected : !options.public,
      localhost: typeof data.localhost === "boolean" ? data.localhost : Boolean(options.localhost),
    };
  }

  async getNetworkPolicy(sandboxId: string, options: BoatRequestOptions = {}): Promise<BoatSandboxNetworkInfo> {
    const { data } = await this.requestJson<{ network?: BoatSandboxNetworkInfo }>(
      "GET",
      `/sandboxes/${encodeURIComponent(sandboxId)}/network?include=inboundAllow`,
      options,
    );
    if (!data?.network) {
      throw new BoatError("Boat did not return network policy details.", 502);
    }
    return data.network;
  }

  async setNetworkPolicy(
    sandboxId: string,
    policy: BoatNetworkPolicyRequest,
    options: BoatRequestOptions = {},
  ): Promise<BoatSandboxNetworkInfo> {
    const { data } = await this.requestJson<{ network?: BoatSandboxNetworkInfo }>(
      "PUT",
      `/sandboxes/${encodeURIComponent(sandboxId)}/network?include=inboundAllow`,
      { ...options, body: policy },
    );
    if (!data?.network) {
      throw new BoatError("Boat did not return the updated network policy.", 502);
    }
    return data.network;
  }

  /**
   * Waits for the command's exit code. Detached commands and timeouts above 30 seconds use a tracked
   * process tree. A lost exit status fails with command_status_unknown.
   */
  async execCommand(
    sandboxId: string,
    request: BoatCommandRequest,
    options: BoatRequestOptions & {
      readonly pollMs?: number;
      readonly maxOutputBytes?: number;
      readonly onStarted?: () => void;
    } = {},
  ): Promise<BoatCommandResult> {
    const timeoutSeconds = Math.min(Math.max(Math.ceil(request.timeoutSeconds ?? 30), 1), 600);
    const timeoutMs = options.timeoutMs ?? timeoutSeconds * 1_000;
    const deadline = Date.now() + timeoutMs;
    const detached = request.detached ?? timeoutSeconds > 30;

    const { data } = await this.requestJson<Record<string, unknown>>(
      "POST",
      `/sandboxes/${encodeURIComponent(sandboxId)}/commands`,
      {
        signal: options.signal,
        timeoutMs: detached ? 60_000 : Math.min(timeoutMs + 15_000, 120_000),
        body: { ...request, timeoutSeconds, ...(detached && { detached: true }) },
      },
    );

    options.onStarted?.();
    const started = parseCommandFields(data ?? {});
    if (started.exitCode !== null || started.timedOut) {
      return {
        exitCode: started.exitCode ?? 124,
        stdout: started.stdout,
        stderr: started.stderr,
        timedOut: started.timedOut,
        signal: started.signal,
        oomKilled: started.oomKilled,
        ...(started.outputTruncated && { outputTruncated: true }),
      };
    }
    if (!started.processId) {
      throw new BoatError("Boat did not report the command's exit status.", 502, {
        code: "command_status_unknown",
      });
    }
    return await this.followCommand(sandboxId, started.processId, {
      deadline,
      maxOutputBytes: options.maxOutputBytes ?? BOAT_COMMAND_MAX_OUTPUT_BYTES,
      pollMs: options.pollMs ?? 250,
      signal: options.signal,
    });
  }

  /**
   * Reads a detached command's output from its start until it ends. Stops the
   * command when the deadline passes, the signal aborts, or a read fails.
   */
  private async followCommand(
    sandboxId: string,
    processId: string,
    options: {
      readonly deadline: number;
      readonly maxOutputBytes: number;
      readonly pollMs: number;
      readonly signal?: AbortSignal;
    },
  ): Promise<BoatCommandResult> {
    const { deadline, maxOutputBytes, pollMs, signal } = options;
    let stdout = "";
    let stderr = "";
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let stdoutTruncated = false;
    let stderrTruncated = false;
    let stdoutOffset = 0;
    let stderrOffset = 0;
    let outputTruncated = false as boolean;
    // A sandbox on an older Boat agent cannot read by offset. It returns the end of each log only.
    let tailOnly = false;

    const read = async (requestSignal?: AbortSignal): Promise<BoatCommandStatus> => {
      for (;;) {
        try {
          const status = await this.getCommandStatus(
            sandboxId,
            processId,
            tailOnly
              ? { tailBytes: 65_536, signal: requestSignal }
              : { stdoutOffset, stderrOffset, signal: requestSignal },
          );
          if (tailOnly) {
            stdout = status.stdout;
            stderr = status.stderr;
            outputTruncated ||= status.outputTruncated === true;
          } else {
            if (!stdoutTruncated) {
              const chunkBytes = Buffer.byteLength(status.stdout, "utf8");
              if (stdoutBytes + chunkBytes > maxOutputBytes) {
                stdoutTruncated = true;
                outputTruncated = true;
              } else {
                stdout += status.stdout;
                stdoutBytes += chunkBytes;
              }
            }
            if (!stderrTruncated) {
              const chunkBytes = Buffer.byteLength(status.stderr, "utf8");
              if (stderrBytes + chunkBytes > maxOutputBytes) {
                stderrTruncated = true;
                outputTruncated = true;
              } else {
                stderr += status.stderr;
                stderrBytes += chunkBytes;
              }
            }
            if (status.stdoutNextOffset !== undefined) stdoutOffset = status.stdoutNextOffset;
            if (status.stderrNextOffset !== undefined) stderrOffset = status.stderrNextOffset;
          }
          return status;
        } catch (error) {
          if (error instanceof BoatError && error.status === 409 && error.code === "agent_outdated" && !tailOnly) {
            tailOnly = true;
            continue;
          }
          throw error;
        }
      }
    };

    const result = (status: BoatCommandStatus, timedOut: boolean): BoatCommandResult => ({
      exitCode: timedOut ? 124 : (status.exitCode as number),
      stdout,
      stderr,
      timedOut,
      signal: status.signal,
      ...(outputTruncated && { outputTruncated: true }),
    });

    let ended = false;
    try {
      for (;;) {
        signal?.throwIfAborted();
        const status = await read(signal);
        ended = status.status !== "running";
        if (ended && !status.more) {
          if (status.exitCode === null) {
            // Boat's agent forgot a lost process, and the process can still run.
            if (status.status === "lost") await this.stopCommand(sandboxId, processId).catch(() => undefined);
            throw new BoatError(
              status.status === "lost"
                ? "Boat lost track of the command, so its exit status is unknown. The command may have run."
                : "Boat did not report the command's exit status.",
              502,
              { code: "command_status_unknown" },
            );
          }
          return result(status, status.timedOut);
        }
        if (!ended && Date.now() >= deadline) break;
        if (!status.more) {
          await pause(Math.min(pollMs, Math.max(50, deadline - Date.now())), undefined, { signal });
        }
      }
    } catch (error) {
      if (!ended) await this.stopCommand(sandboxId, processId).catch(() => undefined);
      throw signal?.aborted ? (signal.reason ?? error) : error;
    }

    const stopped = await this.stopCommand(sandboxId, processId).catch(() => undefined);
    const final = await read().catch(() => undefined);
    if (stopped?.signaled === false && final !== undefined && final.exitCode !== null) {
      return result(final, final.timedOut);
    }
    return {
      exitCode: 124,
      stdout,
      stderr,
      timedOut: true,
      signal: final?.signal,
      ...(outputTruncated && { outputTruncated: true }),
    };
  }

  async startDetachedCommand(
    sandboxId: string,
    request: Omit<BoatCommandRequest, "detached" | "stream">,
    options: BoatRequestOptions = {},
  ): Promise<BoatDetachedCommand> {
    const timeoutSeconds = Math.min(Math.max(Math.ceil(request.timeoutSeconds ?? 600), 1), 600);
    const { data } = await this.requestJson<Record<string, unknown>>(
      "POST",
      `/sandboxes/${encodeURIComponent(sandboxId)}/commands`,
      {
        signal: options.signal,
        timeoutMs: options.timeoutMs ?? 60_000,
        body: {
          ...request,
          detached: true,
          timeoutSeconds,
        },
      },
    );
    const parsed = parseCommandFields(data ?? {});
    if (!parsed.processId) {
      throw new BoatError("Boat did not return a processId for detached command.", 502);
    }
    return {
      processId: parsed.processId,
      pid: parsed.pid,
      commandId: parsed.commandId,
    };
  }

  async getCommandStatus(
    sandboxId: string,
    processId: string,
    options: BoatRequestOptions & {
      readonly tailBytes?: number;
      readonly stdoutOffset?: number;
      readonly stderrOffset?: number;
    } = {},
  ): Promise<BoatCommandStatus> {
    const query = new URLSearchParams();
    if (options.tailBytes !== undefined) query.set("tailBytes", String(options.tailBytes));
    if (options.stdoutOffset !== undefined) query.set("stdoutOffset", String(options.stdoutOffset));
    if (options.stderrOffset !== undefined) query.set("stderrOffset", String(options.stderrOffset));
    const qs = query.toString();
    const { data } = await this.requestJson<Record<string, unknown>>(
      "GET",
      `/sandboxes/${encodeURIComponent(sandboxId)}/commands/${encodeURIComponent(processId)}${qs ? `?${qs}` : ""}`,
      options,
    );
    const parsed = parseCommandFields(data ?? {}, processId);
    return {
      processId: parsed.processId ?? processId,
      status:
        parsed.status ?? (parsed.exitCode !== null || parsed.running === false ? "exited" : "running"),
      exitCode: parsed.exitCode,
      signal: parsed.signal,
      timedOut: parsed.timedOut,
      stdout: parsed.stdout,
      stderr: parsed.stderr,
      stdoutNextOffset: parsed.stdoutNextOffset,
      stderrNextOffset: parsed.stderrNextOffset,
      more: parsed.more,
      ...(parsed.outputTruncated && { outputTruncated: true }),
    };
  }

  /**
   * Stops a detached command and every process it started: `SIGTERM`, then
   * `SIGKILL` after 5 seconds. `signaled` is `false` when the command had
   * already ended, and `undefined` when Boat no longer knows the process.
   */
  async stopCommand(
    sandboxId: string,
    processId: string,
    options: BoatRequestOptions = {},
  ): Promise<{ readonly signaled: boolean | undefined }> {
    const { data } = await this.requestJson<{ signaled?: unknown }>(
      "DELETE",
      `/sandboxes/${encodeURIComponent(sandboxId)}/commands/${encodeURIComponent(processId)}`,
      { ...options, allowStatuses: [404, 409, 410] },
    );
    return { signaled: typeof data?.signaled === "boolean" ? data.signaled : undefined };
  }

  /**
   * Streams NDJSON `CommandAttachFrame` objects from a detached command,
   * automatically reconnecting when Boat emits a 10-minute `reconnect` frame.
   */
  async *streamCommand(
    sandboxId: string,
    processId: string,
    options: {
      readonly stdoutOffset?: number;
      readonly stderrOffset?: number;
      readonly signal?: AbortSignal;
    } = {},
  ): AsyncGenerator<BoatCommandAttachFrame> {
    let stdoutOffset = options.stdoutOffset;
    let stderrOffset = options.stderrOffset;

    for (;;) {
      options.signal?.throwIfAborted();
      const { apiKey, baseUrl } = this.resolveAuth();
      const query = new URLSearchParams();
      if (stdoutOffset !== undefined) query.set("stdoutOffset", String(stdoutOffset));
      if (stderrOffset !== undefined) query.set("stderrOffset", String(stderrOffset));
      const qs = query.toString();

      const response = await this.fetcher(
        `${baseUrl}/sandboxes/${encodeURIComponent(sandboxId)}/commands/${encodeURIComponent(processId)}/stream${qs ? `?${qs}` : ""}`,
        {
          method: "GET",
          headers: this.baseHeaders(apiKey, { Accept: "application/x-ndjson, application/json" }),
          signal: options.signal,
        },
      );

      if (!response.ok) {
        const text = await response.text().catch(() => "");
        let parsed: unknown = null;
        try {
          parsed = text ? JSON.parse(text) : null;
        } catch {
          parsed = { message: text.slice(0, 300) };
        }
        const { message, code, retryable } = parseErrorEnvelope(parsed, response.status);
        throw new BoatError(message, response.status, { code, retryable });
      }

      if (!response.body) {
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let shouldReconnect = false;
      let streamDone = false;

      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            streamDone = true;
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          for (let newline = buffer.indexOf("\n"); newline !== -1; newline = buffer.indexOf("\n")) {
            const line = buffer.slice(0, newline).trim();
            buffer = buffer.slice(newline + 1);
            if (!line) continue;
            const frame = JSON.parse(line) as BoatCommandAttachFrame;
            if (frame.type === "stdout" && frame.nextOffset !== undefined) {
              stdoutOffset = frame.nextOffset;
            } else if (frame.type === "stderr" && frame.nextOffset !== undefined) {
              stderrOffset = frame.nextOffset;
            } else if (frame.type === "attached" || frame.type === "reconnect") {
              if (frame.stdoutOffset !== undefined) stdoutOffset = frame.stdoutOffset;
              if (frame.stderrOffset !== undefined) stderrOffset = frame.stderrOffset;
            }
            if (frame.type === "reconnect") {
              shouldReconnect = true;
              break;
            }
            yield frame;
            if (frame.type === "exit" || frame.type === "error") {
              return;
            }
          }
          if (shouldReconnect) break;
        }
        if (!shouldReconnect) {
          buffer += decoder.decode();
          const tail = buffer.trim();
          if (tail) {
            const frame = JSON.parse(tail) as BoatCommandAttachFrame;
            if (frame.type === "reconnect") {
              if (frame.stdoutOffset !== undefined) stdoutOffset = frame.stdoutOffset;
              if (frame.stderrOffset !== undefined) stderrOffset = frame.stderrOffset;
              shouldReconnect = true;
            } else {
              yield frame;
              return;
            }
          }
        }
      } finally {
        if (!streamDone) void reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }

      if (!shouldReconnect) return;
    }
  }

  async readFileBase64(sandboxId: string, filePath: string, options: BoatRequestOptions = {}): Promise<Buffer> {
    const query = new URLSearchParams({ path: filePath, encoding: "base64" });
    const { data } = await this.requestJson<{ content?: string }>(
      "GET",
      `/sandboxes/${encodeURIComponent(sandboxId)}/files?${query.toString()}`,
      { ...options, timeoutMs: options.timeoutMs ?? 60_000 },
    );
    if (typeof data?.content !== "string") {
      throw new BoatError("Boat returned invalid file content.", 502);
    }
    return Buffer.from(data.content, "base64");
  }

  async writeFileBase64(
    sandboxId: string,
    filePath: string,
    content: Uint8Array,
    options: BoatRequestOptions = {},
  ): Promise<void> {
    await this.requestJson<unknown>("PUT", `/sandboxes/${encodeURIComponent(sandboxId)}/files`, {
      ...options,
      timeoutMs: options.timeoutMs ?? 60_000,
      body: {
        path: filePath,
        content: Buffer.from(content.buffer, content.byteOffset, content.byteLength).toString("base64"),
        encoding: "base64",
      },
    });
  }

  async createFolder(sandboxId: string, folderPath: string, options: BoatRequestOptions = {}): Promise<void> {
    await this.requestJson<unknown>("POST", `/sandboxes/${encodeURIComponent(sandboxId)}/files/folder`, {
      ...options,
      timeoutMs: options.timeoutMs ?? 60_000,
      body: { path: folderPath },
    });
  }

  async deleteFile(
    sandboxId: string,
    filePath: string,
    options: BoatRequestOptions & { readonly recursive?: boolean } = {},
  ): Promise<void> {
    const query = new URLSearchParams({ path: filePath });
    if (options.recursive) query.set("recursive", "true");
    await this.requestJson<unknown>(
      "DELETE",
      `/sandboxes/${encodeURIComponent(sandboxId)}/files?${query.toString()}`,
      { ...options, timeoutMs: options.timeoutMs ?? 60_000 },
    );
  }

  async createDownloadUrl(
    sandboxId: string,
    filePath: string,
    options: BoatRequestOptions & { readonly ttlSeconds?: number } = {},
  ): Promise<BoatSignedFileUrl> {
    const { data } = await this.requestJson<BoatSignedFileUrl>(
      "POST",
      `/sandboxes/${encodeURIComponent(sandboxId)}/files/download-url`,
      {
        ...options,
        body: { path: filePath, ...(options.ttlSeconds !== undefined && { ttlSeconds: options.ttlSeconds }) },
      },
    );
    if (typeof data?.url !== "string" || !data.url) {
      throw new BoatError("Boat did not return a download URL.", 502);
    }
    return data;
  }

  async createUploadUrl(
    sandboxId: string,
    filePath: string,
    options: BoatRequestOptions & { readonly ttlSeconds?: number } = {},
  ): Promise<BoatSignedFileUrl> {
    const { data } = await this.requestJson<BoatSignedFileUrl>(
      "POST",
      `/sandboxes/${encodeURIComponent(sandboxId)}/files/upload-url`,
      {
        ...options,
        body: { path: filePath, ...(options.ttlSeconds !== undefined && { ttlSeconds: options.ttlSeconds }) },
      },
    );
    if (typeof data?.url !== "string" || !data.url) {
      throw new BoatError("Boat did not return an upload URL.", 502);
    }
    return data;
  }

  async downloadSignedUrl(
    url: string,
    options: BoatRequestOptions = {},
  ): Promise<ReadableStream<Uint8Array> | Uint8Array> {
    const response = await this.fetcher(url, {
      method: "GET",
      signal: combineSignals(options.signal, options.timeoutMs ?? 120_000),
    });
    if (!response.ok) {
      throw new BoatError(`Signed file download failed with status ${response.status}.`, response.status);
    }
    return response.body ?? new Uint8Array(await response.arrayBuffer());
  }

  async uploadSignedUrl(url: string, content: Uint8Array, options: BoatRequestOptions = {}): Promise<void> {
    const copy = new Uint8Array(content.byteLength);
    copy.set(content);
    const response = await this.fetcher(url, {
      method: "PUT",
      body: copy,
      signal: combineSignals(options.signal, options.timeoutMs ?? 120_000),
    });
    if (!response.ok) {
      throw new BoatError(`Signed file upload failed with status ${response.status}.`, response.status);
    }
  }

  async readArtifactBytes(
    sandboxId: string,
    filePath: string,
    options: BoatRequestOptions & { readonly maxBytes?: number; readonly allowEmpty?: boolean } = {},
  ): Promise<Buffer> {
    const { apiKey, baseUrl } = this.resolveAuth();
    const maxBytes = options.maxBytes ?? BOAT_DEFAULT_MAX_ARTIFACT_BYTES;
    const encodedPath = encodeURIComponent(filePath);

    const artifactResp = await this.fetcher(
      `${baseUrl}/sandboxes/${encodeURIComponent(sandboxId)}/artifacts?path=${encodedPath}`,
      {
        method: "GET",
        headers: this.baseHeaders(apiKey),
        signal: combineSignals(options.signal, options.timeoutMs ?? 25_000),
      },
    );

    if (artifactResp.ok) {
      const lengthHeader = Number(artifactResp.headers.get("content-length") ?? "0");
      if (lengthHeader > maxBytes) {
        throw new BoatError("Artifact exceeded size limit.", 413, { code: "file_too_large" });
      }
      const bytes = Buffer.from(await artifactResp.arrayBuffer());
      if (!options.allowEmpty && bytes.byteLength === 0) {
        throw new BoatError("Boat returned an empty artifact.", 502);
      }
      if (bytes.byteLength > maxBytes) {
        throw new BoatError("Artifact exceeded size limit.", 413, { code: "file_too_large" });
      }
      return bytes;
    }

    if (artifactResp.status !== 404 && artifactResp.status !== 405 && artifactResp.status !== 501) {
      throw new BoatError(`Could not read artifact from Boat (status ${artifactResp.status}).`, artifactResp.status);
    }

    const bytes = await this.readFileBase64(sandboxId, filePath, options);
    if ((!options.allowEmpty && bytes.byteLength === 0) || bytes.byteLength > maxBytes) {
      throw new BoatError("Artifact file size is invalid.", 413, { code: "file_too_large" });
    }
    return bytes;
  }

  async getSavedSnapshot(name: string, options: BoatRequestOptions = {}): Promise<BoatSavedSnapshot | null> {
    const { status, data } = await this.requestJson<unknown>(
      "GET",
      `/saved-snapshots/${encodeURIComponent(name)}`,
      { ...options, allowStatuses: [404] },
    );
    if (status === 404) return null;
    return parseSavedSnapshot(data);
  }

  async saveSavedSnapshot(
    sandboxId: string,
    name: string,
    options: BoatRequestOptions = {},
  ): Promise<BoatSavedSnapshot> {
    const { data } = await this.requestJson<unknown>("POST", "/saved-snapshots", {
      ...options,
      body: { sandboxId, name },
    });
    const snapshot = parseSavedSnapshot(data);
    if (!snapshot) {
      throw new BoatError("Boat did not return saved snapshot metadata.", 502);
    }
    return snapshot;
  }

  async deleteSavedSnapshot(name: string, options: BoatRequestOptions = {}): Promise<void> {
    await this.requestJson<unknown>("DELETE", `/saved-snapshots/${encodeURIComponent(name)}`, {
      ...options,
      allowStatuses: [404],
    });
  }

  async waitSavedSnapshotReady(
    name: string,
    options: BoatRequestOptions & { readonly pollMs?: number } = {},
  ): Promise<BoatSavedSnapshot> {
    const timeoutMs = options.timeoutMs ?? 600_000;
    const pollMs = options.pollMs ?? 2_000;
    const deadline = Date.now() + timeoutMs;

    for (;;) {
      options.signal?.throwIfAborted();
      const snapshot = await this.getSavedSnapshot(name, { signal: options.signal });
      if (!snapshot) {
        throw new BoatError(`Saved snapshot "${name}" was not found.`, 404, { code: "not_found" });
      }
      if (snapshot.status === "ready") return snapshot;
      if (snapshot.status === "failed") {
        throw new BoatError(
          `Saved snapshot "${name}" failed: ${snapshot.error ?? "unknown error"}.`,
          502,
          { code: "snapshot_failed" },
        );
      }
      if (Date.now() >= deadline) {
        throw new BoatError(`Timed out waiting for saved snapshot "${name}" (${snapshot.status}).`, 504, {
          code: "timeout",
        });
      }
      await pause(Math.min(pollMs, Math.max(100, deadline - Date.now())), undefined, {
        signal: options.signal,
      });
    }
  }
}

export function createBoatClient(config: BoatClientConfig = {}): BoatClient {
  return new BoatClient(config);
}
