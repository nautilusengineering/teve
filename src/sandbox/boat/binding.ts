import { createHash } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import {
  BoatError,
  normalizeBoatState,
  type BoatClient,
  type BoatCreateSandboxRequest,
  type BoatDesktopUrl,
  type BoatDesktopUrlOptions,
  type BoatLifecycleState,
  type BoatRequestOptions,
  type BoatResumeSandboxRequest,
  type BoatSandboxInfo,
} from "./client.js";

const VALID_LABEL_KEY = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,62}$/;
const MAX_LABEL_VALUE_BYTES = 256;
const MAX_LABELS = 20;

/**
 * External store mapping a persistent machine key (such as an agent ID or
 * operator ID) to its Boat sandbox ID.
 */
export interface BoatSandboxBindingStore {
  get(input: { readonly key: string; readonly signal?: AbortSignal }): Promise<string | null> | string | null;
  /**
   * Atomically claims `sandboxId` for `key`.
   * Return `{ claimed: false, sandboxId: existingId }` if another caller beat
   * this one; BoatSandbox deletes its duplicate and attaches to `existingId`.
   */
  claim(input: {
    readonly key: string;
    readonly sandboxId: string;
    readonly signal?: AbortSignal;
  }):
    | Promise<{ readonly claimed: boolean; readonly sandboxId: string }>
    | { readonly claimed: boolean; readonly sandboxId: string };
  /** Removes the binding for `key` only if it still points to `sandboxId`. */
  release?(input: {
    readonly key: string;
    readonly sandboxId: string;
    readonly signal?: AbortSignal;
  }): Promise<void> | void;
}

export interface BoatMachineStateSnapshot {
  readonly state: BoatLifecycleState;
  readonly sandboxId: string | null;
  readonly sandbox: BoatSandboxInfo | null;
}

export interface BoatMachineLookupOptions extends BoatRequestOptions {
  readonly key: string;
  readonly namespace?: string;
  readonly binding?: BoatSandboxBindingStore;
  /**
   * Explicit labels identifying the machine on Boat (for example
   * `{ agent: agentId, source: "my-app" }`). When omitted, defaults to
   * `{ "teve.machine": <key>, ...(namespace && { "teve.namespace": namespace }) }`.
   */
  readonly matchLabels?: Readonly<Record<string, string>>;
}

export interface BoatMachineEnsureOptions extends BoatMachineLookupOptions {
  readonly create?: Omit<BoatCreateSandboxRequest, "labels"> & {
    readonly labels?: Readonly<Record<string, string>>;
  };
  readonly resume?: BoatResumeSandboxRequest;
  /**
   * Replaces the `Idempotency-Key` that is derived from the lookup labels.
   * Every worker must pass the same value for the same machine.
   */
  readonly idempotencyKey?: string;
  /**
   * Who in the Boat organization can use the machine. Default: `"private"`,
   * because the desktop holds signed-in sessions. A new machine is created
   * private, and an existing shared one is made private before use.
   */
  readonly visibility?: "private" | "shared";
  readonly readyTimeoutMs?: number;
  readonly pollMs?: number;
}

/** Builds a clean Boat-safe display name from a human label and stable key. */
export function boatSandboxName(label: string, key: string, prefix = "teve"): string {
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const suffix = key.replace(/[^a-zA-Z0-9]/g, "").slice(-8).toLowerCase();
  const safePrefix = prefix
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return [safePrefix || "teve", slug || "machine", suffix].filter(Boolean).join("-");
}

/** Encodes a key so it always fits within Boat's 256-byte label value limit. */
export function encodeBoatLabelValue(value: string): string {
  if (Buffer.byteLength(value, "utf8") <= 200) return value;
  return `sha256-${createHash("sha256").update(value).digest("hex").slice(0, 32)}`;
}

/** Builds the default Boat lookup labels for a persistent machine key. */
export function defaultMachineMatchLabels(
  key: string,
  namespace?: string,
): Record<string, string> {
  return {
    "teve.machine": encodeBoatLabelValue(key),
    ...(namespace ? { "teve.namespace": encodeBoatLabelValue(namespace) } : {}),
  };
}

/** Validates labels against Boat Public API v1 constraints before sending. */
export function validateBoatLabels(labels: Readonly<Record<string, string>>): Record<string, string> {
  const entries = Object.entries(labels);
  if (entries.length > MAX_LABELS) {
    throw new Error(`Boat sandboxes support at most ${MAX_LABELS} labels (received ${entries.length}).`);
  }
  const clean: Record<string, string> = {};
  for (const [key, value] of entries) {
    if (!VALID_LABEL_KEY.test(key)) {
      throw new Error(
        `Invalid Boat label key "${key}". Keys must match ${VALID_LABEL_KEY.source}.`,
      );
    }
    if (Buffer.byteLength(value, "utf8") > MAX_LABEL_VALUE_BYTES) {
      throw new Error(`Boat label "${key}" exceeds ${MAX_LABEL_VALUE_BYTES} UTF-8 bytes.`);
    }
    clean[key] = value;
  }
  return clean;
}

function resolveMatchLabels(options: Pick<BoatMachineLookupOptions, "key" | "namespace" | "matchLabels">): Record<string, string> {
  if (options.matchLabels && Object.keys(options.matchLabels).length > 0) {
    return validateBoatLabels(options.matchLabels);
  }
  return validateBoatLabels(defaultMachineMatchLabels(options.key, options.namespace));
}

export function boatSandboxIsGone(sandbox: BoatSandboxInfo | null | undefined): boolean {
  if (!sandbox) return true;
  const bucket = normalizeBoatState(sandbox.state);
  if (bucket === "uncreated") return true;
  return Boolean(sandbox.dataExpiredAt) && bucket !== "running";
}

/**
 * The sandboxes that carry every label, oldest first. Every worker sees the
 * same order, so the first entry is the one they all use.
 */
async function listBoatSandboxesByLabels(
  client: BoatClient,
  labels: Readonly<Record<string, string>>,
  options: BoatRequestOptions = {},
): Promise<BoatSandboxInfo[]> {
  const required = validateBoatLabels(labels);
  const sandboxes = await client.listSandboxes({ labels: required }, options);
  const requiredEntries = Object.entries(required);

  return sandboxes
    .filter((sandbox) => {
      if (boatSandboxIsGone(sandbox)) return false;
      if (sandbox.access === "view") return false;
      return requiredEntries.every(([k, v]) => sandbox.labels?.[k] === v);
    })
    .sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? "") || a.id.localeCompare(b.id));
}

/**
 * Finds the Boat sandbox that carries every key/value in `labels`. With more
 * than one match it returns the oldest, whatever their states, so that every
 * caller picks the same one. A sandbox in `error` still counts: Boat can
 * resume it.
 */
export async function findBoatSandboxByLabels(
  client: BoatClient,
  labels: Readonly<Record<string, string>>,
  options: BoatRequestOptions = {},
): Promise<BoatSandboxInfo | null> {
  return (await listBoatSandboxesByLabels(client, labels, options))[0] ?? null;
}

const MAX_IDEMPOTENCY_GENERATIONS = 6;
const KEY_REUSED_LOOKUP_MS = 15_000;

/** The `Idempotency-Key` for the sandbox that `labels` identify. The same labels give the same key in every process. */
export function boatIdempotencyKey(labels: Readonly<Record<string, string>>): string {
  const canonical = JSON.stringify(Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)));
  return `teve-${createHash("sha256").update(canonical).digest("hex").slice(0, 32)}`;
}

function isBoatConflict(error: unknown, code: string): boolean {
  return error instanceof BoatError && error.status === 409 && error.code === code;
}

/**
 * Creates or reuses the sandbox identified by these labels. Concurrent creates must share Boat's
 * idempotency key. Discover a competing create by labels and advance keys deterministically after
 * deletion.
 */
export async function createBoatSandboxOnce(
  client: BoatClient,
  request: BoatCreateSandboxRequest & { readonly labels: Readonly<Record<string, string>> },
  options: BoatRequestOptions & {
    readonly identityLabels: Readonly<Record<string, string>>;
    readonly idempotencyKey?: string;
  },
): Promise<BoatSandboxInfo> {
  const { signal } = options;
  const baseKey = options.idempotencyKey ?? boatIdempotencyKey(options.identityLabels);
  const deadline = Date.now() + (options.timeoutMs ?? 90_000);
  let notFound: BoatError | undefined;

  for (let generation = 0; generation < MAX_IDEMPOTENCY_GENERATIONS; generation++) {
    const idempotencyKey = generation === 0 ? baseKey : `${baseKey}-${generation}`;
    let created: BoatSandboxInfo | undefined;
    let keyReused = false;
    for (;;) {
      try {
        created = await client.createSandbox(request, { idempotencyKey, signal });
        break;
      } catch (error) {
        if (isBoatConflict(error, "idempotency_in_progress") && Date.now() < deadline) {
          await pause(1_000, undefined, { signal });
          continue;
        }
        if (isBoatConflict(error, "idempotency_key_reused")) {
          keyReused = true;
          break;
        }
        // Boat does not document its answer for a key whose sandbox was
        // deleted. If it answers "not found", the next key is the way on.
        // `snapshot_not_found` is a missing `from`, which no key can fix.
        if (
          error instanceof BoatError &&
          (error.status === 404 || error.status === 410) &&
          error.code !== "snapshot_not_found"
        ) {
          notFound = error;
          break;
        }
        throw error;
      }
    }
    if (created === undefined) {
      if (!keyReused) continue;
      const lookupUntil = Math.min(deadline, Date.now() + KEY_REUSED_LOOKUP_MS);
      for (;;) {
        const winner = await findBoatSandboxByLabels(client, options.identityLabels, { signal });
        if (winner) return winner;
        if (Date.now() >= lookupUntil) break;
        await pause(1_000, undefined, { signal });
      }
      continue;
    }
    const live = await client.getSandbox(created.id, { signal });
    if (live && !boatSandboxIsGone(live)) return live;
  }
  if (notFound) throw notFound;
  throw new BoatError(
    `Could not create a Boat sandbox for ${JSON.stringify(options.identityLabels)}: its last ${MAX_IDEMPOTENCY_GENERATIONS} idempotency keys all point to deleted sandboxes. Retry in 24 hours, or pass a new idempotencyKey.`,
    409,
    { code: "idempotency_exhausted" },
  );
}

export async function requirePrivateBoatSandbox(
  client: BoatClient,
  sandbox: BoatSandboxInfo,
  signal?: AbortSignal,
): Promise<void> {
  if (sandbox.visibility !== "shared") return;
  try {
    await client.unshareSandbox(sandbox.id, { signal });
  } catch (error) {
    throw new BoatError(
      `Boat sandbox ${sandbox.id} is shared with its organization, and this machine must be private. Boat refused to make it private: ${error instanceof Error ? error.message : String(error)} Run "boat unshare ${sandbox.id}" as its creator, or pass visibility: "shared".`,
      error instanceof BoatError ? error.status : 409,
      { code: "sandbox_shared", cause: error },
    );
  }
}

type EnsureResult = { readonly sandboxId: string; readonly sandbox: BoatSandboxInfo; readonly created: boolean };
// Single-flight in-process deduplication scoped per BoatClient so isolated
// clients/orgs/tests never share flight state.
const clientFlights = new WeakMap<BoatClient, Map<string, Promise<EnsureResult>>>();

function flightsFor(client: BoatClient): Map<string, Promise<EnsureResult>> {
  let flights = clientFlights.get(client);
  if (!flights) {
    flights = new Map();
    clientFlights.set(client, flights);
  }
  return flights;
}

function awaitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error("Aborted"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error("Aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/**
 * Reads the live status of a persistent machine without creating or waking it.
 * Heals a missing external binding if Boat already has a sandbox with the machine's labels.
 */
async function resolveExistingMachine(
  client: BoatClient,
  key: string,
  binding: BoatSandboxBindingStore | undefined,
  matchLabels: Readonly<Record<string, string>>,
  signal: AbortSignal | undefined,
): Promise<BoatSandboxInfo | null> {
  if (binding) {
    const boundId = await binding.get({ key, signal });
    if (boundId) {
      const existing = await client.getSandbox(boundId, { signal });
      if (existing && !boatSandboxIsGone(existing)) return existing;
      await binding.release?.({ key, sandboxId: boundId, signal });
    }
  }
  const discovered = await findBoatSandboxByLabels(client, matchLabels, { signal });
  if (!discovered) return null;
  if (!binding) return discovered;
  const claim = await binding.claim({ key, sandboxId: discovered.id, signal });
  return claim.sandboxId === discovered.id
    ? discovered
    : await client.getSandbox(claim.sandboxId, { signal });
}

export async function getPersistentBoatMachineState(
  client: BoatClient,
  options: BoatMachineLookupOptions,
): Promise<BoatMachineStateSnapshot> {
  const matchLabels = resolveMatchLabels(options);
  const sandbox = await resolveExistingMachine(client, options.key, options.binding, matchLabels, options.signal);

  if (!sandbox) {
    return { state: "uncreated", sandboxId: null, sandbox: null };
  }
  return {
    state: normalizeBoatState(sandbox.state),
    sandboxId: sandbox.id,
    sandbox,
  };
}

/**
 * Resolves and atomically claims the persistent machine for this key. A recoverable sandbox retains its
 * binding. New machines are private unless explicitly shared.
 */
export async function ensurePersistentBoatMachine(
  client: BoatClient,
  options: BoatMachineEnsureOptions,
  mapCreateError?: (error: unknown) => unknown,
): Promise<{ readonly sandboxId: string; readonly sandbox: BoatSandboxInfo; readonly created: boolean }> {
  const matchLabels = resolveMatchLabels(options);
  const flightKey = JSON.stringify([options.key, options.namespace ?? "", matchLabels]);
  const flights = flightsFor(client);

  const existingFlight = flights.get(flightKey);
  if (existingFlight !== undefined) {
    const result = await awaitWithSignal(existingFlight, options.signal);
    return { ...result, created: false };
  }

  const run = (async () => {
    const { key, binding } = options;
    const signal = options.signal;
    let sandbox = await resolveExistingMachine(client, key, binding, matchLabels, signal);
    let created = false;

    const visibility = options.visibility ?? options.create?.visibility ?? "private";

    if (!sandbox) {
      const mergedLabels = validateBoatLabels({
        ...(options.create?.labels ?? {}),
        ...matchLabels,
      });
      const freshlyCreated = await createBoatSandboxOnce(
        client,
        {
          ...options.create,
          name: options.create?.name ?? boatSandboxName(key, key),
          labels: mergedLabels,
          visibility,
        },
        {
          identityLabels: matchLabels,
          idempotencyKey: options.idempotencyKey,
          signal,
          timeoutMs: options.readyTimeoutMs,
        },
      ).catch((error: unknown) => {
        throw mapCreateError ? mapCreateError(error) : error;
      });

      if (binding) {
        // Complete the claim even if the caller's signal aborted right after creation
        // so we never leave an unclaimed billable Boat sandbox behind.
        const claim = await binding.claim({ key, sandboxId: freshlyCreated.id });
        if (!claim.claimed && claim.sandboxId !== freshlyCreated.id) {
          void client.deleteSandbox(freshlyCreated.id).catch(() => undefined);
          const winner = await client.getSandbox(claim.sandboxId, { signal });
          if (!winner || boatSandboxIsGone(winner)) {
            throw new BoatError(`Could not load the bound Boat sandbox "${claim.sandboxId}".`, 502);
          }
          sandbox = winner;
        } else {
          sandbox = freshlyCreated;
          created = true;
        }
      } else {
        sandbox = freshlyCreated;
        created = true;
      }
    }

    if (visibility === "private") {
      await requirePrivateBoatSandbox(client, sandbox, signal);
    }

    const running =
      normalizeBoatState(sandbox.state) === "running"
        ? sandbox
        : await client.waitUntilReady(sandbox.id, {
            autoResume: true,
            pollMs: options.pollMs,
            resumeOptions: options.resume,
            signal,
            timeoutMs: options.readyTimeoutMs ?? 90_000,
          });

    return { sandboxId: running.id, sandbox: running, created };
  })();

  flights.set(flightKey, run);
  try {
    return await run;
  } finally {
    if (flights.get(flightKey) === run) {
      flights.delete(flightKey);
    }
  }
}

/** Stops/archives the persistent machine while keeping its disk intact. */
export async function sleepPersistentBoatMachine(
  client: BoatClient,
  options: BoatMachineLookupOptions,
): Promise<BoatMachineStateSnapshot> {
  const current = await getPersistentBoatMachineState(client, options);
  if (!current.sandboxId) {
    return { state: "uncreated", sandboxId: null, sandbox: null };
  }
  const stopped = await client.stopSandbox(current.sandboxId, {}, { signal: options.signal });
  if (!stopped) {
    await options.binding?.release?.({
      key: options.key,
      sandboxId: current.sandboxId,
      signal: options.signal,
    });
    return { state: "uncreated", sandboxId: null, sandbox: null };
  }
  return {
    state: normalizeBoatState(stopped.state),
    sandboxId: stopped.id,
    sandbox: stopped,
  };
}

/** Wakes the persistent machine if needed and mints a fresh interactive desktop/VNC URL. */
export async function openPersistentBoatDesktop(
  client: BoatClient,
  options: BoatMachineEnsureOptions & { readonly desktop?: BoatDesktopUrlOptions },
): Promise<{ readonly sandboxId: string } & BoatDesktopUrl> {
  const { sandboxId } = await ensurePersistentBoatMachine(client, options);
  const desktop = await client.mintDesktopUrl(sandboxId, {
    ...options.desktop,
    signal: options.desktop?.signal ?? options.signal,
  });
  return { sandboxId, ...desktop };
}

/**
 * Permanently deletes the machine, snapshots, and signed-in state. Authorize the machine owner before
 * calling.
 */
export async function resetPersistentBoatMachine(
  client: BoatClient,
  options: BoatMachineLookupOptions,
): Promise<void> {
  const { key, binding, signal } = options;
  const matchLabels = resolveMatchLabels(options);
  const targets = new Set<string>();
  const boundId = binding ? await binding.get({ key, signal }) : null;
  if (boundId) targets.add(boundId);
  for (const labeled of await listBoatSandboxesByLabels(client, matchLabels, { signal })) {
    targets.add(labeled.id);
  }

  for (const id of targets) {
    await client.deleteSandbox(id, { signal });
  }
  if (boundId && binding?.release) {
    await binding.release({ key, sandboxId: boundId, signal });
  }
}
