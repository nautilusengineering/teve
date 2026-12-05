import { posix } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import {
  SANDBOX_AGENT_ENV,
  type SandboxConnection,
} from "../../vendor/eve/public/sandbox/provider.js";
import type {
  SandboxProcess,
  SandboxRemovePathOptions,
  SandboxSession,
  SandboxWriteFilesOptions,
} from "../../vendor/eve/shared/sandbox-session.js";
import {
  BOAT_DIRECT_FILE_MAX_BYTES,
  BoatError,
  isBoatDirectoryError,
  isBoatInvalidPathError,
  isBoatNotFoundError,
  isBoatTransientRetryableError,
  type BoatClient,
  type BoatDesktopUrl,
  type BoatDesktopUrlOptions,
  type BoatForkSandboxRequest,
  type BoatHostPortOptions,
  type BoatHostedPort,
  type BoatSandboxInfo,
  type BoatSandboxNetworkInfo,
  type BoatSavedSnapshot,
} from "./client.js";
import {
  createBoatComputer,
  shellSingleQuote,
  type BoatComputerBackend,
  type BoatComputerController,
} from "./computer.js";
import {
  createBoatCuaDriver,
  type BoatCuaDriver,
  type BoatCuaDriverOptions,
} from "./cua.js";
import { toBoatNetworkPolicy, type BoatSandboxNetworkPolicy } from "./network.js";

export const BOAT_DEFAULT_WORKSPACE_ROOT = "/home/user/workspace";

const BOAT_RESERVED_ENV_KEYS = new Set([
  "ASCII_TOKEN",
  "ASCII_API_URL",
  "AGENT_ID",
  "PRODUCT_MODE",
  "ENVIRONMENT_ID",
  "BOAT_ID",
  "SERVICE_PREVIEW_TOKEN",
  "BOAT_CLI_TOKEN",
]);

const WRITE_CONCURRENCY = 6;
const POLL_FALLBACK_INTERVAL_MS = 250;

export interface BoatSandboxExtensions {
  readonly sandboxId: string;
  readonly machineKey?: string;
  readonly persistent: boolean;
  /** Reads the live Boat sandbox metadata and state without waking it. */
  getInfo(options?: { readonly signal?: AbortSignal }): Promise<BoatSandboxInfo | null>;
  /**
   * Mints a fresh secret-bearing live desktop / noVNC URL for human viewing
   * or taking control (e.g. completing a sign-in or 2FA prompt).
   * Never log or persist the returned URL.
   */
  getDesktopUrl(options?: BoatDesktopUrlOptions): Promise<BoatDesktopUrl>;
  /** Exposes a port inside the sandbox on a public HTTPS URL. */
  hostPort(options: BoatHostPortOptions): Promise<BoatHostedPort>;
  getNetworkPolicy(options?: { readonly signal?: AbortSignal }): Promise<BoatSandboxNetworkInfo>;
  setNetworkPolicy(
    policy: BoatSandboxNetworkPolicy,
    options?: { readonly signal?: AbortSignal },
  ): Promise<void>;
  saveSnapshot(
    name: string,
    options?: { readonly wait?: boolean; readonly timeoutMs?: number; readonly pollMs?: number; readonly signal?: AbortSignal },
  ): Promise<BoatSavedSnapshot>;
  fork(options?: BoatForkSandboxRequest & { readonly signal?: AbortSignal }): Promise<BoatSandboxInfo>;
  readonly cua: BoatCuaDriver;
  readonly computer: BoatComputerController;
}

/** Live sandbox capabilities exposed by a Boat environment. */
export type BoatSandboxSession = SandboxSession & BoatSandboxExtensions;

/** Returns true when `session` is a live {@link BoatSandboxSession}. */
export function isBoatSandboxSession(session: SandboxSession): session is BoatSandboxSession {
  const candidate = session as Partial<BoatSandboxSession>;
  return (
    typeof candidate.sandboxId === "string" &&
    typeof candidate.getDesktopUrl === "function" &&
    typeof candidate.cua === "object" &&
    candidate.cua !== null &&
    typeof candidate.computer === "object" &&
    candidate.computer !== null
  );
}

export function isBoatFileApiPath(absPath: string): boolean {
  const normalized = posix.normalize(absPath);
  return (
    normalized === "/home/user" ||
    normalized.startsWith("/home/user/") ||
    normalized === "/tmp" ||
    normalized.startsWith("/tmp/")
  );
}

export function sanitizeBoatEnv(env: Readonly<Record<string, string>> | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!env) return result;
  for (const [key, value] of Object.entries(env)) {
    if (BOAT_RESERVED_ENV_KEYS.has(key)) {
      throw new Error(`Boat sandbox reserves environment variable "${key}" and rejects overriding it.`);
    }
    result[key] = value;
  }
  return result;
}

export async function ensureBoatWorkspaceRoot(
  client: BoatClient,
  sandboxId: string,
  workspaceRoot: string,
  signal?: AbortSignal,
): Promise<void> {
  const normalized = posix.normalize(workspaceRoot);
  if (normalized === "/" || normalized === "/home/user" || normalized === "/tmp") return;

  if (isBoatFileApiPath(normalized)) {
    try {
      await client.createFolder(sandboxId, normalized, { signal });
      return;
    } catch (error) {
      if (!isBoatInvalidPathError(error)) throw error;
    }
  }

  const quoted = shellSingleQuote(normalized);
  const res = await client.execCommand(
    sandboxId,
    {
      command: `mkdir -p ${quoted} 2>/dev/null || (sudo -n mkdir -p ${quoted} && sudo -n chown "$(id -u):$(id -g)" ${quoted})`,
      timeoutSeconds: 30,
    },
    { signal, timeoutMs: 30_000 },
  );
  if (res.exitCode !== 0) {
    throw new Error(
      `Failed to ensure Boat workspace directory "${normalized}": ${res.stderr.trim() || res.stdout.trim() || `exit ${res.exitCode}`}`,
    );
  }
}

interface OutputChannel {
  readonly stream: ReadableStream<Uint8Array>;
  enqueue(chunk: Uint8Array): void;
  close(): void;
  error(cause: unknown): void;
}

function createOutputChannel(): OutputChannel {
  let closed = false;
  let canceled = false;
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(ctrl) {
      controller = ctrl;
    },
    cancel() {
      canceled = true;
    },
  });
  return {
    stream,
    enqueue(chunk) {
      if (!closed && !canceled && chunk.byteLength > 0) {
        controller.enqueue(chunk);
      }
    },
    close() {
      if (!closed && !canceled) {
        closed = true;
        controller.close();
      }
    },
    error(cause) {
      if (!closed && !canceled) {
        closed = true;
        controller.error(cause);
      }
    },
  };
}

async function mapWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let index = 0;
  const count = Math.min(limit, items.length);
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (index < items.length) {
        const next = items[index++];
        if (next !== undefined) await worker(next);
      }
    }),
  );
}

async function withTransientRetry<T>(
  run: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const delays = [500, 1_000, 2_000];
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try {
      return await run();
    } catch (error) {
      const delay = delays[attempt];
      if (delay === undefined || !isBoatTransientRetryableError(error)) {
        throw error;
      }
      await pause(delay, undefined, { signal });
    }
  }
}

export interface CreateBoatConnectionOptions {
  readonly client: BoatClient;
  readonly sandboxId: string;
  readonly workspaceRoot?: string;
  readonly display?: string;
  readonly computerBackend?: BoatComputerBackend;
  readonly cuaDriver?: BoatCuaDriverOptions;
  readonly env?: Readonly<Record<string, string>>;
  readonly commandTimeoutSeconds?: number;
  readonly machineKey?: string;
  readonly persistent: boolean;
}

export function createBoatConnection(
  options: CreateBoatConnectionOptions,
): SandboxConnection<BoatSandboxExtensions> {
  const { client, sandboxId, display, machineKey, persistent } = options;
  const workspaceRoot = posix.normalize(options.workspaceRoot ?? BOAT_DEFAULT_WORKSPACE_ROOT);
  if (!posix.isAbsolute(workspaceRoot)) {
    throw new Error(`Boat workspaceRoot must be an absolute path, received "${workspaceRoot}".`);
  }
  const baseEnv = { ...SANDBOX_AGENT_ENV, ...sanitizeBoatEnv(options.env) };
  const commandTimeoutSeconds = Math.min(Math.max(options.commandTimeoutSeconds ?? 600, 1), 600);
  const cua = createBoatCuaDriver(client, sandboxId, {
    ...options.cuaDriver,
    sessionSeed: machineKey ?? sandboxId,
  });
  const computer = createBoatComputer(client, sandboxId, {
    backend: options.computerBackend ?? "auto",
    cua,
    display,
  });

  const readViaCommand = async (filePath: string, signal?: AbortSignal): Promise<Uint8Array | null> => {
    const quoted = shellSingleQuote(filePath);
    const result = await withTransientRetry(
      () =>
        client.execCommand(
          sandboxId,
          {
            // The first line is the file's size. Boat caps command output, so
            // the size is what proves that the base64 after it is complete.
            command: [
              `p=${quoted}`,
              'if [ ! -e "$p" ]; then exit 44; fi',
              'if [ -d "$p" ]; then exit 45; fi',
              'if [ ! -r "$p" ]; then exit 46; fi',
              'wc -c < "$p" | tr -d " \\t\\r\\n"; echo',
              'base64 "$p" | tr -d "\\r\\n"',
            ].join("\n"),
            timeoutSeconds: 60,
          },
          { signal, timeoutMs: 60_000 },
        ),
      signal,
    );
    if (result.exitCode === 44) return null;
    if (result.exitCode === 45) throw new Error(`EISDIR: cannot read directory "${filePath}".`);
    if (result.exitCode === 46) throw new Error(`EACCES: cannot read file "${filePath}".`);
    if (result.exitCode !== 0) {
      throw new Error(`Failed to read "${filePath}": ${result.stderr.trim() || `exit ${result.exitCode}`}`);
    }
    const newline = result.stdout.indexOf("\n");
    const size = Number(result.stdout.slice(0, Math.max(newline, 0)));
    const bytes = Buffer.from(newline === -1 ? "" : result.stdout.slice(newline + 1).trim(), "base64");
    if (newline === -1 || !Number.isSafeInteger(size) || bytes.byteLength !== size) {
      throw new Error(
        `Failed to read "${filePath}": Boat returned ${bytes.byteLength} of ${Number.isSafeInteger(size) ? size : "an unknown number of"} bytes. A file outside /home/user and /tmp is read through command output, which Boat caps at 8 MiB.`,
      );
    }
    return bytes;
  };

  const writeViaCommand = async (filePath: string, content: Uint8Array, signal?: AbortSignal): Promise<void> => {
    const dir = posix.dirname(filePath);
    const b64 = Buffer.from(content.buffer, content.byteOffset, content.byteLength).toString("base64");
    const result = await withTransientRetry(
      () =>
        client.execCommand(
          sandboxId,
          {
            command: `mkdir -p ${shellSingleQuote(dir)} && base64 -d > ${shellSingleQuote(filePath)}`,
            stdin: b64,
            timeoutSeconds: 60,
          },
          { signal, timeoutMs: 60_000 },
        ),
      signal,
    );
    if (result.exitCode !== 0) {
      throw new Error(`Failed to write "${filePath}": ${result.stderr.trim() || `exit ${result.exitCode}`}`);
    }
  };

  const removeViaCommand = async (opts: SandboxRemovePathOptions): Promise<void> => {
    const flags = [opts.force ? "-f" : "", opts.recursive ? "-r" : ""].filter(Boolean).join(" ");
    const cmd = `rm ${flags ? `${flags} ` : ""}-- ${shellSingleQuote(opts.path)}`;
    const result = await withTransientRetry(
      () =>
        client.execCommand(
          sandboxId,
          { command: cmd, timeoutSeconds: 60 },
          { signal: opts.signal, timeoutMs: 60_000 },
        ),
      opts.signal,
    );
    if (result.exitCode !== 0) {
      throw new Error(`Failed to remove "${opts.path}": ${result.stderr.trim() || `exit ${result.exitCode}`}`);
    }
  };

  const writeSingleBoatFile = async (
    filePath: string,
    content: Uint8Array,
    signal?: AbortSignal,
  ): Promise<void> => {
    if (!isBoatFileApiPath(filePath)) {
      await writeViaCommand(filePath, content, signal);
      return;
    }
    if (content.byteLength > BOAT_DIRECT_FILE_MAX_BYTES) {
      const signed = await withTransientRetry(
        () => client.createUploadUrl(sandboxId, filePath, { signal }),
        signal,
      );
      await client.uploadSignedUrl(signed.url, content, { signal });
      return;
    }
    try {
      await withTransientRetry(() => client.writeFileBase64(sandboxId, filePath, content, { signal }), signal);
    } catch (error) {
      if (error instanceof BoatError && error.status === 413) {
        const signed = await client.createUploadUrl(sandboxId, filePath, { signal });
        await client.uploadSignedUrl(signed.url, content, { signal });
        return;
      }
      if (isBoatInvalidPathError(error)) {
        await writeViaCommand(filePath, content, signal);
        return;
      }
      throw error;
    }
  };

  const extensions: BoatSandboxExtensions = {
    sandboxId,
    ...(machineKey !== undefined && { machineKey }),
    persistent,
    cua,
    computer,
    getInfo: (opts) => client.getSandbox(sandboxId, opts),
    getDesktopUrl: (opts) => client.mintDesktopUrl(sandboxId, opts),
    hostPort: (opts) => client.hostPort(sandboxId, opts),
    getNetworkPolicy: (opts) => client.getNetworkPolicy(sandboxId, opts),
    async setNetworkPolicy(policy, opts) {
      await client.setNetworkPolicy(sandboxId, toBoatNetworkPolicy(policy), opts);
    },
    async saveSnapshot(name, opts) {
      const saved = await client.saveSavedSnapshot(sandboxId, name, { signal: opts?.signal });
      if (opts?.wait === false || saved.status === "ready") return saved;
      return await client.waitSavedSnapshotReady(name, {
        pollMs: opts?.pollMs,
        signal: opts?.signal,
        timeoutMs: opts?.timeoutMs,
      });
    },
    fork: (opts) => {
      const { signal, ...request } = opts ?? {};
      return client.forkSandbox(sandboxId, request, { signal });
    },
  };

  return {
    workspaceRoot,
    extensions,

    async spawn(spawnOptions): Promise<SandboxProcess> {
      if (spawnOptions.stdin === true) {
        throw new Error("Boat sandbox does not support interactive `stdin` on spawn.");
      }
      spawnOptions.signal?.throwIfAborted();

      const mergedEnv = { ...baseEnv, ...sanitizeBoatEnv(spawnOptions.env) };
      const fullCommand = `cd ${shellSingleQuote(spawnOptions.workingDirectory)} && exec bash -lc ${shellSingleQuote(spawnOptions.command)}`;
      const started = await withTransientRetry(
        () =>
          client.startDetachedCommand(
            sandboxId,
            {
              command: fullCommand,
              env: mergedEnv,
              timeoutSeconds: commandTimeoutSeconds,
            },
            { signal: spawnOptions.signal },
          ),
        spawnOptions.signal,
      );

      const encoder = new TextEncoder();
      const stdout = createOutputChannel();
      const stderr = createOutputChannel();
      const streamAbort = new AbortController();
      let killed = false;
      let killPromise: Promise<void> | undefined;

      // Boat ended the command and gave no exit code, for example after its
      // agent restarted. Only an explicit 0 is a success.
      const exitWithoutCode = (signal?: string | null): number => {
        if (signal) return 128;
        // Boat's agent forgot the process, and the process can still run.
        void client.stopCommand(sandboxId, started.processId).catch(() => undefined);
        stderr.enqueue(
          encoder.encode("\n[boat] Boat did not report the command's exit code. A stop was sent, and the command may not have finished.\n"),
        );
        return 1;
      };

      const kill = (): Promise<void> => {
        killed = true;
        streamAbort.abort(new Error("Command killed"));
        return (killPromise ??= client.stopCommand(sandboxId, started.processId).then(
          () => undefined,
          () => undefined,
        ));
      };

      const onAbort = () => {
        void kill();
      };
      spawnOptions.signal?.addEventListener("abort", onAbort, { once: true });

      const streamSignal = spawnOptions.signal
        ? AbortSignal.any([spawnOptions.signal, streamAbort.signal])
        : streamAbort.signal;

      const finish = (async (): Promise<{ exitCode: number }> => {
        let stdoutOffset = 0;
        let stderrOffset = 0;
        let exitCode: number | null = null;

        try {
          try {
            for await (const frame of client.streamCommand(sandboxId, started.processId, {
              stdoutOffset,
              stderrOffset,
              signal: streamSignal,
            })) {
              if (frame.type === "attached") {
                if (frame.stdoutOffset !== undefined) stdoutOffset = frame.stdoutOffset;
                if (frame.stderrOffset !== undefined) stderrOffset = frame.stderrOffset;
              } else if (frame.type === "stdout") {
                if (frame.data) stdout.enqueue(encoder.encode(frame.data));
                if (frame.nextOffset !== undefined) stdoutOffset = frame.nextOffset;
              } else if (frame.type === "stderr") {
                if (frame.data) stderr.enqueue(encoder.encode(frame.data));
                if (frame.nextOffset !== undefined) stderrOffset = frame.nextOffset;
              } else if (frame.type === "exit") {
                exitCode = frame.exitCode ?? exitWithoutCode(frame.signal);
                break;
              } else if (frame.type === "error") {
                break;
              }
            }
          } catch (error) {
            if (spawnOptions.signal?.aborted || killed) {
              throw spawnOptions.signal?.aborted ? spawnOptions.signal.reason : error;
            }
          }

          if (exitCode === null && !killed && !spawnOptions.signal?.aborted) {
            let useTailOnly = false;
            for (;;) {
              streamSignal.throwIfAborted();
              let status;
              try {
                status = await client.getCommandStatus(
                  sandboxId,
                  started.processId,
                  useTailOnly
                    ? { tailBytes: 65_536, signal: streamSignal }
                    : { stdoutOffset, stderrOffset, signal: streamSignal },
                );
              } catch (error) {
                if (error instanceof BoatError && error.status === 409 && error.code === "agent_outdated" && !useTailOnly) {
                  useTailOnly = true;
                  continue;
                }
                throw error;
              }

              if (!useTailOnly) {
                if (status.stdout) stdout.enqueue(encoder.encode(status.stdout));
                if (status.stderr) stderr.enqueue(encoder.encode(status.stderr));
                if (status.stdoutNextOffset !== undefined) stdoutOffset = status.stdoutNextOffset;
                if (status.stderrNextOffset !== undefined) stderrOffset = status.stderrNextOffset;
              }

              if (status.status === "exited" || status.status === "lost" || status.exitCode !== null) {
                if (useTailOnly) {
                  if (status.stdout) stdout.enqueue(encoder.encode(status.stdout));
                  if (status.stderr) stderr.enqueue(encoder.encode(status.stderr));
                }
                exitCode = status.exitCode ?? (status.timedOut ? 124 : exitWithoutCode(status.signal));
                break;
              }
              if (!status.more) {
                await pause(POLL_FALLBACK_INTERVAL_MS, undefined, { signal: streamSignal });
              }
            }
          }

          const finalCode = exitCode ?? (killed ? 137 : exitWithoutCode());
          stdout.close();
          stderr.close();
          return { exitCode: finalCode };
        } catch (error) {
          if (killed && !spawnOptions.signal?.aborted) {
            stdout.close();
            stderr.close();
            return { exitCode: 137 };
          }
          const cause = spawnOptions.signal?.aborted ? spawnOptions.signal.reason : error;
          stdout.error(cause);
          stderr.error(cause);
          throw cause;
        } finally {
          spawnOptions.signal?.removeEventListener("abort", onAbort);
        }
      })();

      void finish.catch(() => undefined);

      return {
        pid: started.pid,
        stdout: stdout.stream,
        stderr: stderr.stream,
        wait: () => finish,
        kill,
      };
    },

    async readFile(readOptions): Promise<Uint8Array | ReadableStream<Uint8Array> | null> {
      const normalized = posix.normalize(readOptions.path);
      if (!isBoatFileApiPath(normalized)) {
        return await readViaCommand(normalized, readOptions.signal);
      }

      try {
        return await withTransientRetry(
          () => client.readFileBase64(sandboxId, normalized, { signal: readOptions.signal }),
          readOptions.signal,
        );
      } catch (error) {
        if (isBoatNotFoundError(error)) return null;
        if (isBoatDirectoryError(error)) {
          throw new Error(`EISDIR: cannot read directory "${normalized}".`, { cause: error });
        }
        if (error instanceof BoatError && error.status === 413) {
          try {
            const signed = await client.createDownloadUrl(sandboxId, normalized, {
              signal: readOptions.signal,
            });
            return await client.downloadSignedUrl(signed.url, { signal: readOptions.signal });
          } catch (signedError) {
            if (signedError instanceof BoatError && signedError.status === 403 && signedError.code === "inbound_closed") {
              return await readViaCommand(normalized, readOptions.signal);
            }
            throw signedError;
          }
        }
        if (isBoatInvalidPathError(error)) {
          return await readViaCommand(normalized, readOptions.signal);
        }
        throw error;
      }
    },

    async writeFiles(writeOptions: SandboxWriteFilesOptions): Promise<void> {
      if (writeOptions.files.length === 0) return;

      const parentDirs = new Set<string>();
      for (const file of writeOptions.files) {
        const normalized = posix.normalize(file.path);
        if (!isBoatFileApiPath(normalized)) continue;
        const dir = posix.dirname(normalized);
        if (dir !== "/home/user" && dir !== "/tmp" && dir !== "/" && isBoatFileApiPath(dir)) {
          parentDirs.add(dir);
        }
      }

      await mapWithConcurrency([...parentDirs], WRITE_CONCURRENCY, async (dir) => {
        try {
          await withTransientRetry(
            () => client.createFolder(sandboxId, dir, { signal: writeOptions.signal }),
            writeOptions.signal,
          );
        } catch (error) {
          if (!isBoatInvalidPathError(error)) throw error;
        }
      });

      await mapWithConcurrency(writeOptions.files, WRITE_CONCURRENCY, async (file) => {
        await writeSingleBoatFile(posix.normalize(file.path), file.content, writeOptions.signal);
      });
    },

    async removePath(removeOptions: SandboxRemovePathOptions): Promise<void> {
      const normalized = posix.normalize(removeOptions.path);
      if (!isBoatFileApiPath(normalized) || normalized === "/home/user" || normalized === "/tmp") {
        await removeViaCommand({ ...removeOptions, path: normalized });
        return;
      }

      try {
        await withTransientRetry(
          () =>
            client.deleteFile(sandboxId, normalized, {
              recursive: removeOptions.recursive,
              signal: removeOptions.signal,
            }),
          removeOptions.signal,
        );
      } catch (error) {
        if (isBoatNotFoundError(error)) {
          if (removeOptions.force) return;
          throw new Error(`Path not found: ${normalized}`, { cause: error });
        }
        if (isBoatInvalidPathError(error)) {
          await removeViaCommand({ ...removeOptions, path: normalized });
          return;
        }
        throw error;
      }
    },

    async stop(): Promise<void> {
      await client.stopSandbox(sandboxId);
    },
  };
}
