import { spawn as spawnChild } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type Worker } from "@temporalio/worker";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { endSession, getSandboxState, sendMessage, type SessionOutput } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { localToolArtifactStore } from "../src/local-tool-artifacts.js";
import {
  BOAT_CUA_DRIVER_BINARY,
  BOAT_CUA_DRIVER_SOCKET,
  BOAT_CUA_INSTRUCTIONS,
  BOAT_DEFAULT_WORKSPACE_ROOT,
  BoatClient,
  BoatError,
  assertCuaToolName,
  boatIdempotencyKey,
  boatSandboxName,
  buildClickCommand,
  buildCuaCallCommand,
  buildDragCommand,
  buildFocusWindowCommand,
  buildKeyCommand,
  buildMoveCommand,
  buildOpenUrlCommand,
  buildScrollCommand,
  buildTypeCommand,
  buildWriteClipboardCommand,
  computerScreenshot,
  createBoatComputer,
  createBoatConnection,
  createBoatCuaDriver,
  createBoatSandboxImplementation,
  createBoatSandboxOnce,
  cuaGetWindowState,
  defaultCuaSessionLabel,
  detectCuaImageMediaType,
  ensurePersistentBoatMachine,
  findBoatSandboxByLabels,
  getPersistentBoatMachineState,
  isBoatSandboxSession,
  normalizeBoatState,
  normalizeCuaKeyName,
  openPersistentBoatDesktop,
  parseScreenGeometry,
  parseWindowList,
  resetPersistentBoatMachine,
  sleepPersistentBoatMachine,
  stripCuaInlineImages,
  toBoatNetworkPolicy,
  type BoatSandboxBindingStore,
  type BoatSandboxSessionState,
} from "../src/sandbox/boat/index.js";
import { artifactScope } from "../src/tool-artifacts.js";
import { projectStoredToolResult } from "../src/tools/media-result.js";
import { withToolMedia } from "../src/tools/read-file-media.js";
import { createConnectionSession } from "../src/vendor/eve/sandbox/runtime/session.js";
import { SandboxSessionGoneError } from "../src/vendor/eve/public/sandbox/provider.js";
import {
  invalidPreparedSandboxArtifactError,
  invalidSandboxSessionStateError,
} from "../src/vendor/eve/shared/sandbox-recorded-data-error.js";
import { SandboxTemplateNotProvisionedError } from "../src/vendor/eve/shared/sandbox-template-error.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { createMockProvider } from "./mock-model.js";

const SAMPLE_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
]);

const SAMPLE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDaQAAAAASUVORK5CYII=",
  "base64",
);

const CUA_IMAGE_WRITTEN = "\nteve-cua-image-written\n";

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function ndjsonResponse(frames: unknown[], status = 200): Response {
  const text = `${frames.map((frame) => JSON.stringify(frame)).join("\n")}\n`;
  return new Response(text, {
    status,
    headers: { "content-type": "application/x-ndjson" },
  });
}

function binaryResponse(bytes: Uint8Array, mediaType = "image/jpeg", status = 200): Response {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Response(copy, { status, headers: { "content-type": mediaType } });
}

function sessionCtx(id: string) {
  return {
    kind: "session" as const,
    storagePath: "/tmp",
    resolveProjectPath: (p: string) => p,
    session: { id, auth: { current: null, initiator: null }, turn: { id: "t1", sequence: 0 } },
  };
}

interface FakeBoatSandbox {
  id: string;
  state: string;
  labels: Record<string, string>;
  createdAt: string;
  visibility?: string;
  dataExpiredAt?: string;
}

/**
 * Boat's create key is scoped to the request body. Simulate a replayed create and a different-body
 * conflict separately.
 */
function fakeBoat(
  options: {
    createDelayMs?: number;
    resume?: "fails" | "data_expired" | "snapshot_not_found";
    unshare?: "forbidden";
    deletedKey?: "not_found";
  } = {},
) {
  const sandboxes = new Map<string, FakeBoatSandbox>();
  const keys = new Map<string, { body: string; sandbox?: FakeBoatSandbox }>();
  const calls: { method: string; path: string; idempotencyKey?: string; body?: Record<string, unknown> }[] = [];
  let counter = 0;

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const route = url.pathname.replace(/^\/api\/v1/, "");
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    const idempotencyKey = new Headers(init?.headers).get("idempotency-key") ?? undefined;
    calls.push({ method, path: route, ...(idempotencyKey && { idempotencyKey }), ...(body && { body }) });

    if (method === "GET" && route === "/sandboxes") {
      const wanted = url.searchParams.getAll("label").map((entry) => entry.split("=") as [string, string]);
      return jsonResponse({
        sandboxes: [...sandboxes.values()].filter((sb) => wanted.every(([k, v]) => sb.labels[k] === v)),
      });
    }
    if (method === "POST" && route === "/sandboxes") {
      if (body?.from === "snap_missing") {
        return jsonResponse({ error: { code: "snapshot_not_found", message: "Snapshot not found" } }, 404);
      }
      if (body?.from === "snap_unknown_error") {
        return jsonResponse({ error: { code: "not_found", message: "Not found" } }, 404);
      }
      const serialized = JSON.stringify(body);
      const seen = idempotencyKey ? keys.get(idempotencyKey) : undefined;
      if (seen && seen.body !== serialized) {
        return jsonResponse({ error: { code: "idempotency_key_reused", message: "The key was used with another body." } }, 409);
      }
      if (seen && !seen.sandbox) {
        return jsonResponse({ error: { code: "idempotency_in_progress", message: "The first request is still running." } }, 409);
      }
      if (seen?.sandbox && options.deletedKey === "not_found" && !sandboxes.has(seen.sandbox.id)) {
        return jsonResponse({ error: { code: "not_found", message: "Sandbox not found" } }, 404);
      }
      if (seen?.sandbox) return jsonResponse({ sandbox: seen.sandbox }, 202);
      const entry: { body: string; sandbox?: FakeBoatSandbox } = { body: serialized };
      if (idempotencyKey) keys.set(idempotencyKey, entry);
      if (options.createDelayMs) await new Promise((resolve) => setTimeout(resolve, options.createDelayMs));
      const sandbox: FakeBoatSandbox = {
        id: `bx_${++counter}`,
        state: "ready",
        labels: (body?.labels as Record<string, string> | undefined) ?? {},
        createdAt: new Date(Date.UTC(2026, 11, 1, 0, 0, counter)).toISOString(),
        ...(typeof body?.visibility === "string" && { visibility: body.visibility }),
      };
      sandboxes.set(sandbox.id, sandbox);
      entry.sandbox = sandbox;
      return jsonResponse({ sandbox }, 202);
    }
    if (method === "POST" && route.endsWith("/files/folder")) return jsonResponse({ ok: true });

    const match = /^\/sandboxes\/([^/]+)(?:\/(resume|stop|unshare))?$/.exec(route);
    const sandbox = match ? sandboxes.get(decodeURIComponent(match[1]!)) : undefined;
    if (!match || !sandbox) {
      return jsonResponse({ error: { code: "not_found", message: "Sandbox not found" } }, 404);
    }
    const action = match[2];
    if (method === "GET" && !action) return jsonResponse({ sandbox });
    if (method === "POST" && action === "resume") {
      if (options.resume === "snapshot_not_found") {
        return jsonResponse({ error: { code: "snapshot_not_found", message: "Snapshot not found" } }, 404);
      }
      if (sandbox.dataExpiredAt || options.resume === "data_expired") {
        return jsonResponse(
          { error: { code: "snapshot_data_expired", message: "The snapshot data of this sandbox was deleted." } },
          409,
        );
      }
      if (options.resume !== "fails") sandbox.state = "ready";
      return jsonResponse({ sandbox }, 202);
    }
    if (method === "POST" && action === "stop") {
      sandbox.state = "archived";
      return jsonResponse({ sandbox });
    }
    if (method === "POST" && action === "unshare") {
      if (options.unshare === "forbidden") {
        return jsonResponse({ error: { code: "forbidden", message: "Only the creator can unshare a sandbox." } }, 403);
      }
      sandbox.visibility = "private";
      return jsonResponse({ ok: true, sandbox });
    }
    if (method === "DELETE" && !action) {
      sandboxes.delete(sandbox.id);
      return jsonResponse({ ok: true });
    }
    return jsonResponse({ error: { code: "unexpected", message: `${method} ${route}` } }, 500);
  };

  const config = { apiKey: "boat_key", baseUrl: "https://boat.example/api/v1", fetch: fetchImpl, pollMs: 5 };
  return {
    sandboxes,
    calls,
    config,
    client: () => new BoatClient(config),
    creates: () => calls.filter((call) => call.method === "POST" && call.path === "/sandboxes"),
    count: (method: string, suffix: string) =>
      calls.filter((call) => call.method === method && call.path.endsWith(suffix)).length,
  };
}

function mapBindingStore(): { store: Map<string, string>; binding: BoatSandboxBindingStore } {
  const store = new Map<string, string>();
  return {
    store,
    binding: {
      get: ({ key }) => store.get(key) ?? null,
      claim: ({ key, sandboxId }) => {
        const current = store.get(key);
        if (current && current !== sandboxId) return { claimed: false, sandboxId: current };
        store.set(key, sandboxId);
        return { claimed: true, sandboxId };
      },
      release: ({ key, sandboxId }) => {
        if (store.get(key) === sandboxId) store.delete(key);
      },
    },
  };
}

describe("BoatClient and protocol details", () => {
  test("createSandbox defaults noEnv: true, sends Idempotency-Key and org headers", async () => {
    const calls: { url: string; method: string; headers: Headers; body: unknown }[] = [];
    const client = new BoatClient({
      apiKey: "boat_test_key",
      baseUrl: "https://boat.example/api/v1",
      org: "org_acme",
      fetch: async (input, init) => {
        calls.push({
          url: String(input),
          method: init?.method ?? "GET",
          headers: new Headers(init?.headers),
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
        return jsonResponse({ ok: true, sandbox: { id: "bx_abc12345", state: "provisioning" } }, 202);
      },
    });

    const created = await client.createSandbox(
      { name: "agent-ops-1", labels: { agent: "ag_1", source: "my-app" } },
      { idempotencyKey: "idem-key-1" },
    );
    expect(created).toEqual({ id: "bx_abc12345", state: "provisioning" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://boat.example/api/v1/sandboxes");
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer boat_test_key");
    expect(calls[0]!.headers.get("x-boat-org")).toBe("org_acme");
    expect(calls[0]!.headers.get("idempotency-key")).toBe("idem-key-1");
    expect(calls[0]!.body).toEqual({
      name: "agent-ops-1",
      labels: { agent: "ag_1", source: "my-app" },
      noEnv: true,
      ttlSeconds: 3600,
      org: "org_acme",
    });

    await client.createSandbox({ environment: "pos-staging" });
    expect(calls[1]!.body).toEqual({
      environment: "pos-staging",
      ttlSeconds: 3600,
      org: "org_acme",
    });
  });

  test("deleteSandbox sends X-Ascii-Confirm-Delete and ignores 404/410", async () => {
    let seenHeader: string | null = null;
    const client = new BoatClient({
      apiKey: "boat_test_key",
      baseUrl: "https://boat.example/api/v1",
      fetch: async (_input, init) => {
        seenHeader = new Headers(init?.headers).get("x-ascii-confirm-delete");
        return jsonResponse({ error: "not found" }, 404);
      },
    });

    await client.deleteSandbox("bx_del99999");
    expect(seenHeader).toBe("bx_del99999");
  });

  test("waitUntilReady polls boot states and auto-resumes archived sandboxes", async () => {
    const states = ["archived", "restoring", "provisioning", "ready"];
    let resumed = 0;
    const client = new BoatClient({
      apiKey: "boat_test_key",
      baseUrl: "https://boat.example/api/v1",
      fetch: async (input, init) => {
        const url = String(input);
        if (init?.method === "POST" && url.endsWith("/resume")) {
          resumed++;
          return jsonResponse({ sandbox: { id: "bx_live", state: "restoring" } }, 202);
        }
        return jsonResponse({ sandbox: { id: "bx_live", state: states.shift() ?? "ready" } });
      },
    });

    const ready = await client.waitUntilReady("bx_live", { pollMs: 5, timeoutMs: 5_000 });
    expect(ready.state).toBe("ready");
    expect(resumed).toBe(1);
    expect(normalizeBoatState("archived")).toBe("stopped");
    expect(normalizeBoatState("archiving")).toBe("stopping");
    expect(normalizeBoatState("cancelled")).toBe("uncreated");
  });

  test("mintDesktopUrl polls provisioning responses and falls back from ?vnc=1", async () => {
    const routes: string[] = [];
    let step = 0;
    const client = new BoatClient({
      apiKey: "boat_test_key",
      baseUrl: "https://boat.example/api/v1",
      fetch: async (input) => {
        routes.push(String(input));
        step++;
        if (step === 1) return jsonResponse({ error: "not implemented" }, 501);
        if (step === 2) return jsonResponse({ provisioning: true }, 202);
        return jsonResponse({
          ok: true,
          desktopUrl: "https://desktop.boat.dev/vnc.html?_token=secret",
          mode: "vnc",
        });
      },
    });

    const desktop = await client.mintDesktopUrl("bx_desk1", { pollMs: 5, timeoutMs: 5_000, theme: "light" });
    expect(desktop).toEqual({
      desktopUrl: "https://desktop.boat.dev/vnc.html?_token=secret",
      mode: "vnc",
    });
    expect(routes).toEqual([
      "https://boat.example/api/v1/sandboxes/bx_desk1/desktop?vnc=1&theme=light",
      "https://boat.example/api/v1/sandboxes/bx_desk1/desktop?theme=light",
      "https://boat.example/api/v1/sandboxes/bx_desk1/desktop?theme=light",
    ]);
  });

  test("missing BOAT_API_KEY throws BoatError with status 503", async () => {
    const previous = process.env.BOAT_API_KEY;
    delete process.env.BOAT_API_KEY;
    try {
      const client = new BoatClient({ fetch: async () => jsonResponse({}) });
      await expect(client.getSandbox("bx_missing")).rejects.toMatchObject({
        name: "BoatError",
        status: 503,
        code: "unconfigured",
      });
    } finally {
      if (previous !== undefined) process.env.BOAT_API_KEY = previous;
    }
  });
});

describe("Boat network policy translation", () => {
  test("maps standard SandboxNetworkPolicy and Boat-native policies accurately", () => {
    expect(toBoatNetworkPolicy("allow-all")).toEqual({ mode: "open" });
    expect(toBoatNetworkPolicy("deny-all")).toEqual({ mode: "deny" });
    expect(toBoatNetworkPolicy({ allow: ["app.example.com", "api.example.com"] })).toEqual({
      mode: "allow",
      allow: ["app.example.com", "api.example.com"],
    });
    expect(toBoatNetworkPolicy({ allow: { "app.example.com": [] } })).toEqual({
      mode: "allow",
      allow: ["app.example.com"],
    });
    expect(toBoatNetworkPolicy({ allow: ["*"] })).toEqual({ mode: "open" });
    expect(toBoatNetworkPolicy({ allow: [] })).toEqual({ mode: "deny" });
    expect(
      toBoatNetworkPolicy({
        mode: "allow",
        allow: ["app.example.com"],
        inbound: "boat-only",
        inboundAllow: ["192.0.43.7"],
      }),
    ).toEqual({
      mode: "allow",
      allow: ["app.example.com"],
      inbound: "boat-only",
      inboundAllow: ["192.0.43.7"],
    });
  });

  test("rejects unsupported transform, forwardURL, and subnet rules instead of weakening them", () => {
    expect(() =>
      toBoatNetworkPolicy({
        allow: {
          "github.com": [{ transform: [{ headers: { authorization: "Bearer secret" } }] }],
        },
      }),
    ).toThrow(/cannot enforce request transform or forwardURL/i);

    expect(() =>
      toBoatNetworkPolicy({
        allow: { "example.com": [{ forwardURL: "https://proxy.example.com" }] },
      }),
    ).toThrow(/cannot enforce request transform or forwardURL/i);

    expect(() => toBoatNetworkPolicy({ subnets: { deny: ["10.0.0.0/8"] } })).toThrow(/subnets/i);
  });
});

describe("X11 computer-use builders and controller", () => {
  test("strictly validates coordinates, keys, URLs, display, and base64-encodes text", () => {
    expect(buildClickCommand({ x: 120, y: 340, button: "right", clicks: 2 })).toMatch(
      /xdotool mousemove --sync 120 340 click --repeat 2 --delay 100 3$/,
    );
    expect(() => buildClickCommand({ x: -1, y: 0 })).toThrow();
    expect(() => buildClickCommand({ x: 1.5, y: 0 })).toThrow();
    expect(() => buildClickCommand({ x: 10, y: 10, clicks: 4 })).toThrow();
    expect(() => buildMoveCommand({ x: 40_000, y: 10 })).toThrow();

    expect(buildDragCommand({ x: 10, y: 20, toX: 300, toY: 400 })).toMatch(
      /mousemove --sync 10 20 mousedown 1 mousemove --sync 300 400 mouseup 1$/,
    );

    const payload = "Desktop password 'quote' $(rm -rf /) 🚀";
    const typeCmd = buildTypeCommand({ text: payload });
    expect(typeCmd).not.toContain("rm -rf");
    expect(typeCmd).toContain(Buffer.from(payload, "utf8").toString("base64"));

    const clipCmd = buildWriteClipboardCommand({ text: payload });
    expect(clipCmd).not.toContain("rm -rf");
    expect(clipCmd).toContain(Buffer.from(payload, "utf8").toString("base64"));

    expect(buildKeyCommand({ key: "ctrl+l" })).toMatch(/xdotool key --clearmodifiers 'ctrl\+l'$/);
    expect(() => buildKeyCommand({ key: "Return; id" })).toThrow();
    expect(() => buildClickCommand({ x: 1, y: 1 }, ":0; id")).toThrow();

    expect(buildScrollCommand({ x: 500, y: 500, direction: "down", amount: 5 })).toMatch(
      /click --repeat 5 --delay 80 5$/,
    );
    expect(() => buildScrollCommand({ x: 500, y: 500, direction: "down", amount: 50 })).toThrow();

    expect(buildOpenUrlCommand({ url: "https://admin.example.com/login?next=1" })).toMatch(
      /nohup xdg-open 'https:\/\/admin\.example\.com\/login\?next=1'/,
    );
    expect(() => buildOpenUrlCommand({ url: "javascript:alert(1)" })).toThrow();
    expect(() => buildOpenUrlCommand({ url: "file:///etc/passwd" })).toThrow();

    expect(buildFocusWindowCommand({ windowId: 12345 })).toMatch(/xdotool windowactivate --sync 12345$/);
    expect(() => buildFocusWindowCommand({ windowId: -5 })).toThrow();

    expect(parseScreenGeometry("1920 1080\n")).toEqual({ width: 1920, height: 1080 });
    expect(parseWindowList("101\tChromium - Admin Portal\n202\tTerminal\nbadline\n")).toEqual([
      { id: 101, title: "Chromium - Admin Portal" },
      { id: 202, title: "Terminal" },
    ]);
  });

  test("screenshot uses /artifacts first, falls back to /files?encoding=base64, and cleans temp file", async () => {
    const cleaned: string[] = [];
    const client1 = new BoatClient({
      apiKey: "boat_key",
      baseUrl: "https://boat.example/api/v1",
      fetch: async (input, init) => {
        const url = String(input);
        if (init?.method === "POST" && url.endsWith("/commands")) {
          const body = JSON.parse(String(init.body)) as { command: string };
          if (body.command.startsWith("rm -f ")) {
            cleaned.push(body.command);
            return jsonResponse({ exitCode: 0, stdout: "", stderr: "", timedOut: false });
          }
          return jsonResponse({
            exitCode: 0,
            stdout: "GEOM:1440 900\nWIN:Chromium - Patheon Back Office\n",
            stderr: "",
            timedOut: false,
          });
        }
        if (url.includes("/artifacts?")) {
          return binaryResponse(SAMPLE_JPEG);
        }
        return jsonResponse({ error: "unexpected" }, 500);
      },
    });

    const computer1 = createBoatComputer(client1, "bx_pos1");
    const shot1 = await computer1.screenshot({ maxWidth: 1280, quality: 80 });
    expect(shot1.width).toBe(1440);
    expect(shot1.height).toBe(900);
    expect(shot1.activeWindow).toBe("Chromium - Patheon Back Office");
    expect(shot1.bytes.equals(SAMPLE_JPEG)).toBe(true);
    await expect.poll(() => cleaned.length).toBe(1);

    const client2 = new BoatClient({
      apiKey: "boat_key",
      baseUrl: "https://boat.example/api/v1",
      fetch: async (input, init) => {
        const url = String(input);
        if (init?.method === "POST" && url.endsWith("/commands")) {
          return jsonResponse({ exitCode: 0, stdout: "GEOM:1280 720\nWIN:\n", stderr: "", timedOut: false });
        }
        if (url.includes("/artifacts?")) return jsonResponse({ error: "not found" }, 404);
        if (url.includes("/files?") && url.includes("encoding=base64")) {
          return jsonResponse({ content: SAMPLE_JPEG.toString("base64") });
        }
        return jsonResponse({ error: "unexpected" }, 500);
      },
    });
    const shot2 = await createBoatComputer(client2, "bx_pos1").screenshot();
    expect(shot2.width).toBe(1280);
    expect(shot2.height).toBe(720);
    expect(shot2.bytes.equals(SAMPLE_JPEG)).toBe(true);
  });
});

describe("BoatCuaDriver and cua-driver computer backend", () => {
  test("validates tool names, builds Boat socket call commands, and detects PNG/JPEG magic bytes", () => {
    expect(assertCuaToolName("get_window_state")).toBe("get_window_state");
    expect(() => assertCuaToolName("click; rm -rf /")).toThrow();
    expect(() => assertCuaToolName("Click")).toThrow();

    const cmd = buildCuaCallCommand({
      toolName: "get_window_state",
      screenshotOutFile: "/tmp/teve-cua-1.img",
    });
    expect(cmd).toContain(BOAT_CUA_DRIVER_BINARY);
    expect(cmd).toContain(BOAT_CUA_DRIVER_SOCKET);
    expect(cmd).toContain("--screenshot-out-file '/tmp/teve-cua-1.img'");
    expect(cmd).toContain("'get_window_state'");
    expect(cmd).not.toContain("timeout");

    const limited = buildCuaCallCommand({ toolName: "run_steps", screenshotOutFile: "/tmp/teve-cua-2.img", limitSeconds: 70 });
    expect(limited).toContain('if command -v timeout >/dev/null 2>&1; then CUA_LIMIT="timeout -k 5 70"; else CUA_LIMIT=""; fi');
    expect(limited).toContain(`$CUA_LIMIT "$CUA_BIN" call --socket "$CUA_SOCK" --screenshot-out-file '/tmp/teve-cua-2.img' 'run_steps'`);
    expect(() =>
      buildCuaCallCommand({ toolName: "run_steps", screenshotOutFile: "/tmp/teve-cua-2.img", limitSeconds: 1.5 }),
    ).toThrow(/limitSeconds/);

    expect(detectCuaImageMediaType(SAMPLE_PNG)).toBe("image/png");
    expect(detectCuaImageMediaType(SAMPLE_JPEG)).toBe("image/jpeg");
    expect(defaultCuaSessionLabel("agent-1")).toMatch(/^teve-[0-9a-f]{12}$/);
    expect(normalizeCuaKeyName("Return")).toBe("return");
    expect(normalizeCuaKeyName("BackSpace")).toBe("delete");
    expect(normalizeCuaKeyName("Page_Down")).toBe("pagedown");
  });

  test("BoatCuaDriver passes JSON args via stdin, keeps one session label, pulls PNG screenshot, and cleans up", async () => {
    const invocations: { command: string; stdin?: string }[] = [];
    const cleaned: string[] = [];
    const artifacts = new Map<string, Buffer>();

    const client = new BoatClient({
      apiKey: "boat_key",
      baseUrl: "https://boat.example/api/v1",
      fetch: async (input, init) => {
        const url = String(input);
        if (init?.method === "POST" && url.endsWith("/commands")) {
          const body = JSON.parse(String(init.body)) as { command: string; stdin?: string };
          if (body.command.startsWith("rm -f ")) {
            cleaned.push(body.command);
            return jsonResponse({ exitCode: 0, stdout: "", stderr: "", timedOut: false });
          }
          invocations.push(body);
          if (body.command.includes('status --socket')) {
            return jsonResponse({
              exitCode: 0,
              stdout: `BIN:${BOAT_CUA_DRIVER_BINARY}\nSOCK:${BOAT_CUA_DRIVER_SOCKET}\nCua Driver daemon is running.\n`,
              stderr: "",
              timedOut: false,
            });
          }
          const outMatch = /--screenshot-out-file '([^']+)'/.exec(body.command);
          if (body.command.includes("'get_window_state'")) {
            artifacts.set(outMatch![1]!, SAMPLE_PNG);
            return jsonResponse({
              exitCode: 0,
              stdout: JSON.stringify({
                snapshot_id: "s0000002a",
                elements: [{ element_token: "s0000002a:11", role: "button", label: "Save Member" }],
              }),
              stderr: CUA_IMAGE_WRITTEN,
              timedOut: false,
            });
          }
          return jsonResponse({
            exitCode: 0,
            stdout: JSON.stringify({ effect: "confirmed", route: "accessibility" }),
            stderr: "",
            timedOut: false,
          });
        }
        if (url.includes("/artifacts?")) {
          const filePath = new URL(url).searchParams.get("path")!;
          const bytes = artifacts.get(filePath);
          return bytes ? binaryResponse(bytes, "image/png") : jsonResponse({ error: "not found" }, 404);
        }
        return jsonResponse({ error: `unexpected ${url}` }, 500);
      },
    });

    const cua = createBoatCuaDriver(client, "bx_cua1", { sessionSeed: "ag_desktop_1" });
    const status = await cua.status();
    expect(status).toEqual({
      available: true,
      running: true,
      binary: BOAT_CUA_DRIVER_BINARY,
      socket: BOAT_CUA_DRIVER_SOCKET,
      output: "Cua Driver daemon is running.",
    });

    const snap = await cua.getWindowState({ pid: 844, window_id: 10725 });
    expect(snap.data).toMatchObject({ snapshot_id: "s0000002a" });
    expect(snap.screenshot?.mediaType).toBe("image/png");
    expect(snap.screenshot?.bytes.equals(SAMPLE_PNG)).toBe(true);

    const snapStdin = JSON.parse(invocations[1]!.stdin!) as Record<string, unknown>;
    expect(snapStdin).toEqual({ pid: 844, window_id: 10725, session: cua.session });
    await expect.poll(() => cleaned.length).toBe(1);

    await cua.click({ target: { kind: "window", pid: 844, window_id: 10725 }, element_token: "s0000002a:11" });
    const clickStdin = JSON.parse(invocations[2]!.stdin!) as Record<string, unknown>;
    expect(clickStdin.session).toBe(cua.session);
    expect(clickStdin.element_token).toBe("s0000002a:11");
    expect(invocations[2]!.command).toMatch(/--screenshot-out-file '\/tmp\/teve-cua-[^']+\.img' 'click'/);
    expect(cleaned).toHaveLength(1);

    await cua.listSessions();
    expect(JSON.parse(invocations[3]!.stdin!)).toEqual({});
  });

  test("BoatComputerController uses cua-driver when running in auto mode and falls back to X11 when unavailable", async () => {
    const seenCalls: { tool?: string; stdin?: Record<string, unknown>; x11?: string }[] = [];
    const artifacts = new Map<string, Buffer>();

    const makeClient = (cuaRunning: boolean) =>
      new BoatClient({
        apiKey: "boat_key",
        baseUrl: "https://boat.example/api/v1",
        fetch: async (input, init) => {
          const url = String(input);
          if (init?.method === "POST" && url.endsWith("/commands")) {
            const body = JSON.parse(String(init.body)) as { command: string; stdin?: string };
            if (body.command.startsWith("rm -f ")) {
              return jsonResponse({ exitCode: 0, stdout: "", stderr: "", timedOut: false });
            }
            if (body.command.includes('status --socket')) {
              return jsonResponse({
                exitCode: cuaRunning ? 0 : 1,
                stdout: cuaRunning ? `BIN:${BOAT_CUA_DRIVER_BINARY}\nSOCK:${BOAT_CUA_DRIVER_SOCKET}\nrunning` : "not running",
                stderr: "",
                timedOut: false,
              });
            }
            if (body.command.includes("call ")) {
              const toolMatch = /'([a-z0-9_]+)'\s*;/.exec(body.command);
              const outMatch = /--screenshot-out-file '([^']+)'/.exec(body.command);
              seenCalls.push({ tool: toolMatch?.[1], stdin: body.stdin ? JSON.parse(body.stdin) : undefined });
              if (toolMatch?.[1] === "get_desktop_state") {
                artifacts.set(outMatch![1]!, SAMPLE_PNG);
                return jsonResponse({
                  exitCode: 0,
                  stdout: JSON.stringify({ screenshot_width: 1440, screenshot_height: 900, capture_id: "cap_1", active_window: "Admin" }),
                  stderr: CUA_IMAGE_WRITTEN,
                  timedOut: false,
                });
              }
              return jsonResponse({ exitCode: 0, stdout: JSON.stringify({ ok: true }), stderr: "", timedOut: false });
            }
            seenCalls.push({ x11: body.command });
            return jsonResponse({ exitCode: 0, stdout: "1280 720\n", stderr: "", timedOut: false });
          }
          if (url.includes("/artifacts?")) {
            const bytes = artifacts.get(new URL(url).searchParams.get("path")!);
            return bytes ? binaryResponse(bytes, "image/png") : jsonResponse({ error: "not found" }, 404);
          }
          return jsonResponse({ error: `unexpected ${url}` }, 500);
        },
      });

    const clientRunning = makeClient(true);
    const cua = createBoatCuaDriver(clientRunning, "bx_auto1");
    const compAuto = createBoatComputer(clientRunning, "bx_auto1", { backend: "auto", cua });
    const shot = await compAuto.screenshot({ maxWidth: 1280 });
    expect(shot.mediaType).toBe("image/png");
    expect(shot.captureId).toBe("cap_1");
    expect(shot.width).toBe(1440);
    await compAuto.click({ x: 100, y: 200, button: "right", clicks: 2 });
    await compAuto.key({ key: "ctrl+l" });
    await compAuto.key({ key: "Return" });
    await compAuto.type({ text: "hello desktop" });

    expect(seenCalls.map((c) => c.tool)).toEqual(["get_desktop_state", "click", "hotkey", "press_key", "type_text"]);
    expect(seenCalls[1]!.stdin).toMatchObject({ target: { kind: "desktop", display_id: "primary" }, x: 100, y: 200, button: "right", count: 2 });
    expect(seenCalls[2]!.stdin).toMatchObject({ keys: ["ctrl", "l"] });
    expect(seenCalls[3]!.stdin).toMatchObject({ key: "return" });
    expect(seenCalls[4]!.stdin).toMatchObject({ text: "hello desktop" });

    seenCalls.length = 0;
    const clientDown = makeClient(false);
    const cuaDown = createBoatCuaDriver(clientDown, "bx_auto2");
    const compFallback = createBoatComputer(clientDown, "bx_auto2", { backend: "auto", cua: cuaDown });
    await compFallback.click({ x: 10, y: 20 });
    expect(seenCalls[0]?.x11).toContain("xdotool mousemove --sync 10 20");
  });

  test("cuaGetWindowState projects PNG screenshots into toolArtifacts and redacts raw base64", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "teve-cua-media-"));
    const store = localToolArtifactStore(dir);
    const scope = artifactScope("cua-test", "default", "teve:agent:s1", "run1");
    const target = { store, scope, expiresAt: Date.now() + 60_000 };
    const output = {
      sandboxId: "bx_1",
      tool: "get_window_state",
      session: "teve-1234567890ab",
      data: { snapshot_id: "s0000002a", elements: [{ element_token: "s0000002a:1", label: "Login" }] },
      mediaType: "image/png" as const,
      screenshotBase64: SAMPLE_PNG.toString("base64"),
    };
    const ctx = { callId: "cua-1", toolName: "cua_get_window_state", getSandbox: async () => undefined };
    const signal = new AbortController().signal;

    try {
      const views = await withToolMedia(true, () =>
        projectStoredToolResult(cuaGetWindowState, output, ctx, { target, claude: false, signal }),
      );
      expect(views.attachments).toHaveLength(1);
      expect(views.attachments![0]).toMatchObject({ kind: "media", mediaType: "image/png", filename: "get_window_state.png" });
      expect(JSON.stringify(views)).not.toContain(output.screenshotBase64);
      expect(views.modelOutput).toMatchObject({
        type: "content",
        value: [
          { type: "text", text: expect.stringContaining("s0000002a:1") },
          { type: "file", mediaType: "image/png", filename: "get_window_state.png" },
        ],
      });
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Persistent machine binding and race recovery", () => {
  test("label lookup returns the oldest usable match, so every worker picks the same sandbox", async () => {
    const labels = { agent: "ag_desktop", source: "my-app" };
    const client = new BoatClient({
      apiKey: "boat_key",
      baseUrl: "https://boat.example/api/v1",
      fetch: async (input) => {
        const query = new URL(String(input)).searchParams;
        expect(query.getAll("label")).toEqual(["agent=ag_desktop", "source=my-app"]);
        return jsonResponse({
          sandboxes: [
            { id: "bx_wrong_agent", state: "ready", createdAt: "2026-11-01T00:00:00Z", labels: { agent: "other", source: "my-app" } },
            { id: "bx_newer", state: "idle", createdAt: "2026-12-03T11:00:00Z", labels },
            { id: "bx_first", state: "error", createdAt: "2026-12-01T09:00:00Z", labels },
            { id: "bx_removed", state: "cancelled", createdAt: "2026-11-02T00:00:00Z", labels },
            { id: "bx_expired", state: "archived", createdAt: "2026-11-03T00:00:00Z", dataExpiredAt: "2026-11-30T00:00:00Z", labels },
            { id: "bx_teammate", state: "ready", createdAt: "2026-11-04T00:00:00Z", access: "view", labels },
          ],
        });
      },
    });

    const found = await findBoatSandboxByLabels(client, labels);
    expect(found?.id).toBe("bx_first");
  });

  test("atomic claim race deletes duplicate sandbox and attaches to winning sandbox", async () => {
    const deleted: string[] = [];
    const client = new BoatClient({
      apiKey: "boat_key",
      baseUrl: "https://boat.example/api/v1",
      fetch: async (input, init) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url.includes("/sandboxes?")) {
          return jsonResponse({ sandboxes: [] });
        }
        if (method === "POST" && url.endsWith("/sandboxes")) {
          return jsonResponse({ sandbox: { id: "bx_loser", state: "ready" } }, 202);
        }
        if (method === "GET" && url.endsWith("/sandboxes/bx_loser")) {
          return jsonResponse({ sandbox: { id: "bx_loser", state: "ready" } });
        }
        if (method === "DELETE" && url.endsWith("/sandboxes/bx_loser")) {
          deleted.push("bx_loser");
          return jsonResponse({ ok: true });
        }
        if (method === "GET" && url.endsWith("/sandboxes/bx_winner")) {
          return jsonResponse({ sandbox: { id: "bx_winner", state: "ready" } });
        }
        return jsonResponse({ error: `unexpected ${method} ${url}` }, 500);
      },
    });

    const binding: BoatSandboxBindingStore = {
      get: () => null,
      claim: () => ({ claimed: false, sandboxId: "bx_winner" }),
    };

    const ensured = await ensurePersistentBoatMachine(client, {
      key: "ag_race",
      binding,
      matchLabels: { agent: "ag_race", source: "my-app" },
    });
    expect(ensured.sandboxId).toBe("bx_winner");
    expect(ensured.created).toBe(false);
    await expect.poll(() => deleted).toEqual(["bx_loser"]);
  });

  test("a repeated create returns the first sandbox, and a different body falls back to the label winner", async () => {
    const boat = fakeBoat();
    const labels = { agent: "ag_once", source: "my-app" };
    const first = await createBoatSandboxOnce(boat.client(), { name: "agent-a", labels }, { identityLabels: labels });
    const again = await createBoatSandboxOnce(boat.client(), { name: "agent-a", labels }, { identityLabels: labels });
    const otherBody = await createBoatSandboxOnce(boat.client(), { name: "agent-b", labels }, { identityLabels: labels });
    expect([first.id, again.id, otherBody.id]).toEqual(["bx_1", "bx_1", "bx_1"]);
    expect(boat.sandboxes.size).toBe(1);
    expect(boat.creates().map((call) => call.idempotencyKey)).toEqual(Array(3).fill(boatIdempotencyKey(labels)));
    expect(boatIdempotencyKey({ source: "my-app", agent: "ag_once" })).toBe(boatIdempotencyKey(labels));
    expect(boatIdempotencyKey({ agent: "ag_other", source: "my-app" })).not.toBe(boatIdempotencyKey(labels));
  });

  test("a key that still points to a deleted sandbox moves every worker to the same next key", async () => {
    const boat = fakeBoat();
    const labels = { agent: "ag_reset", source: "my-app" };
    const key = boatIdempotencyKey(labels);
    const request = { name: "agent-reset", labels };
    expect((await createBoatSandboxOnce(boat.client(), request, { identityLabels: labels })).id).toBe("bx_1");
    boat.sandboxes.delete("bx_1");

    const [a, b] = await Promise.all([
      createBoatSandboxOnce(boat.client(), request, { identityLabels: labels }),
      createBoatSandboxOnce(boat.client(), request, { identityLabels: labels }),
    ]);
    expect([a.id, b.id]).toEqual(["bx_2", "bx_2"]);
    expect(boat.sandboxes.size).toBe(1);
    expect(new Set(boat.creates().map((call) => call.idempotencyKey))).toEqual(new Set([key, `${key}-1`]));

    const strict = fakeBoat({ deletedKey: "not_found" });
    expect((await createBoatSandboxOnce(strict.client(), request, { identityLabels: labels })).id).toBe("bx_1");
    strict.sandboxes.delete("bx_1");
    expect((await createBoatSandboxOnce(strict.client(), request, { identityLabels: labels })).id).toBe("bx_2");
    expect(strict.creates().map((call) => call.idempotencyKey)).toEqual([key, key, `${key}-1`]);
  });

  test("a caller with another body waits for the create that is still running and gets its sandbox", async () => {
    const boat = fakeBoat({ createDelayMs: 150 });
    const labels = { agent: "ag_deploy", source: "my-app" };
    const [oldDeploy, newDeploy] = await Promise.all([
      createBoatSandboxOnce(boat.client(), { name: "agent-a", labels }, { identityLabels: labels }),
      createBoatSandboxOnce(boat.client(), { name: "agent-b", labels }, { identityLabels: labels }),
    ]);
    expect([oldDeploy.id, newDeploy.id]).toEqual(["bx_1", "bx_1"]);
    expect(boat.sandboxes.size).toBe(1);
    expect(boat.creates().map((call) => call.idempotencyKey)).toEqual(Array(2).fill(boatIdempotencyKey(labels)));
  });

  test("a create that Boat answers with \"not found\" for its own reasons reports that error", async () => {
    const boat = fakeBoat();
    const labels = { agent: "ag_snap", source: "my-app" };
    await expect(
      createBoatSandboxOnce(boat.client(), { name: "agent-snap", labels, from: "snap_missing" }, { identityLabels: labels }),
    ).rejects.toMatchObject({ name: "BoatError", status: 404, code: "snapshot_not_found" });
    expect(boat.creates()).toHaveLength(1);

    await expect(
      createBoatSandboxOnce(boat.client(), { name: "agent-snap", labels, from: "snap_unknown_error" }, { identityLabels: labels }),
    ).rejects.toMatchObject({ name: "BoatError", status: 404, code: "not_found" });
    expect(boat.sandboxes.size).toBe(0);
  });

  test("a bound machine whose snapshot data Boat deleted is replaced and never resumed", async () => {
    const boat = fakeBoat();
    const expired = {
      id: "bx_old",
      state: "archived",
      labels: { "teve.machine": "ag_exp" },
      createdAt: "2026-11-01T00:00:00Z",
      dataExpiredAt: "2026-11-20T00:00:00Z",
    };
    boat.sandboxes.set("bx_old", expired);
    const { store, binding } = mapBindingStore();
    store.set("ag_exp", "bx_old");

    expect((await getPersistentBoatMachineState(boat.client(), { key: "ag_exp", binding })).state).toBe("uncreated");
    expect(store.has("ag_exp")).toBe(false);

    store.set("ag_exp", "bx_old");
    const ensured = await ensurePersistentBoatMachine(boat.client(), { key: "ag_exp", binding, pollMs: 5 });
    expect(ensured).toMatchObject({ sandboxId: "bx_1", created: true });
    expect(store.get("ag_exp")).toBe("bx_1");
    expect(boat.count("POST", "/resume")).toBe(0);
    expect(boat.sandboxes.has("bx_old")).toBe(true);

    const running = fakeBoat();
    running.sandboxes.set("bx_old", { ...expired, state: "ready" });
    const kept = mapBindingStore();
    kept.store.set("ag_exp", "bx_old");
    expect(
      (await ensurePersistentBoatMachine(running.client(), { key: "ag_exp", binding: kept.binding, pollMs: 5 })).sandboxId,
    ).toBe("bx_old");
  });

  test("a machine that stays in error keeps its binding and is not replaced", async () => {
    const boat = fakeBoat({ resume: "fails" });
    boat.sandboxes.set("bx_err", {
      id: "bx_err",
      state: "error",
      labels: { "teve.machine": "ag_err" },
      createdAt: "2026-12-01T00:00:00Z",
    });
    const { store, binding } = mapBindingStore();
    store.set("ag_err", "bx_err");

    await expect(
      ensurePersistentBoatMachine(boat.client(), { key: "ag_err", binding, pollMs: 5 }),
    ).rejects.toMatchObject({ name: "BoatError", code: "sandbox_error" });
    expect(boat.count("POST", "/resume")).toBe(1);
    expect(boat.creates()).toHaveLength(0);
    expect(boat.count("DELETE", "/bx_err")).toBe(0);
    expect(store.get("ag_err")).toBe("bx_err");
    expect((await getPersistentBoatMachineState(boat.client(), { key: "ag_err", binding })).state).toBe("error");
    expect(normalizeBoatState("error")).toBe("error");
    expect(normalizeBoatState("migrating")).toBe("starting");
  });

  test("state, sleep, desktop, and reset helpers maintain binding consistency", async () => {
    const store = new Map<string, string>();
    const binding: BoatSandboxBindingStore = {
      get: ({ key }) => store.get(key) ?? null,
      claim: ({ key, sandboxId }) => {
        const existing = store.get(key);
        if (existing && existing !== sandboxId) return { claimed: false, sandboxId: existing };
        store.set(key, sandboxId);
        return { claimed: true, sandboxId };
      },
      release: ({ key, sandboxId }) => {
        if (store.get(key) === sandboxId) store.delete(key);
      },
    };

    let state: string | null = "ready";
    const client = new BoatClient({
      apiKey: "boat_key",
      baseUrl: "https://boat.example/api/v1",
      fetch: async (input, init) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url.includes("/sandboxes?")) {
          return jsonResponse({
            sandboxes: state
              ? [{ id: "bx_agent1", state, labels: { "teve.machine": "agent-1" } }]
              : [],
          });
        }
        if (method === "GET" && url.endsWith("/sandboxes/bx_agent1")) {
          if (!state) return jsonResponse({ error: "not found" }, 404);
          return jsonResponse({ sandbox: { id: "bx_agent1", state, labels: { "teve.machine": "agent-1" } } });
        }
        if (method === "POST" && url.endsWith("/stop")) {
          state = "archived";
          return jsonResponse({ sandbox: { id: "bx_agent1", state: "archived" } }, 200);
        }
        if (method === "POST" && url.endsWith("/resume")) {
          state = "ready";
          return jsonResponse({ sandbox: { id: "bx_agent1", state: "ready" } }, 202);
        }
        if (method === "POST" && url.includes("/desktop")) {
          return jsonResponse({ desktopUrl: "https://desktop.boat.dev/vnc?_token=t1", mode: "vnc" });
        }
        if (method === "DELETE" && url.endsWith("/sandboxes/bx_agent1")) {
          state = null;
          return jsonResponse({ ok: true });
        }
        return jsonResponse({ error: `unexpected ${method} ${url}` }, 500);
      },
    });

    const initial = await getPersistentBoatMachineState(client, { key: "agent-1", binding });
    expect(initial.state).toBe("running");
    expect(initial.sandboxId).toBe("bx_agent1");
    expect(store.get("agent-1")).toBe("bx_agent1");

    const slept = await sleepPersistentBoatMachine(client, { key: "agent-1", binding });
    expect(slept.state).toBe("stopped");

    const opened = await openPersistentBoatDesktop(client, { key: "agent-1", binding, pollMs: 5 });
    expect(opened).toEqual({
      sandboxId: "bx_agent1",
      desktopUrl: "https://desktop.boat.dev/vnc?_token=t1",
      mode: "vnc",
    });

    await resetPersistentBoatMachine(client, { key: "agent-1", binding });
    expect(store.has("agent-1")).toBe(false);
    expect((await getPersistentBoatMachineState(client, { key: "agent-1", binding })).state).toBe("uncreated");
    expect(boatSandboxName("Desktop Operator!", "ag_1234567890", "agent")).toBe("agent-desktop-operator-34567890");
  });
});

describe("Boat command cancellation and exit status", () => {
  function commandBoat(
    status: (read: number, stopped: boolean) => Record<string, unknown>,
    stop: Record<string, unknown> = { running: false, signaled: true },
  ) {
    const posts: Record<string, unknown>[] = [];
    const stops: string[] = [];
    const offsets: (string | null)[] = [];
    const client = new BoatClient({
      apiKey: "boat_key",
      baseUrl: "https://boat.example/api/v1",
      fetch: async (input, init) => {
        const url = new URL(String(input));
        const method = init?.method ?? "GET";
        if (method === "POST" && url.pathname.endsWith("/commands")) {
          posts.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
          return jsonResponse({ processId: 41, pid: 4141 });
        }
        if (method === "GET" && url.pathname.endsWith("/commands/41")) {
          offsets.push(url.searchParams.get("stdoutOffset"));
          return jsonResponse({ processId: 41, ...status(offsets.length, stops.length > 0) });
        }
        if (method === "DELETE" && url.pathname.endsWith("/commands/41")) {
          stops.push("41");
          return jsonResponse(stop);
        }
        return jsonResponse({ error: `unexpected ${method} ${url}` }, 500);
      },
    });
    return { client, posts, stops, offsets };
  }

  const running = (read: number) =>
    read === 1
      ? { status: "running", exitCode: null, stdout: "step 1 done\n", stderr: "", stdoutNextOffset: 12, stderrNextOffset: 0 }
      : { status: "running", exitCode: null, stdout: "", stderr: "", stdoutNextOffset: 12, stderrNextOffset: 0 };

  test("a long command is detached, read by offset, and stopped when its time is up", async () => {
    const boat = commandBoat((read, stopped) =>
      stopped
        ? { status: "exited", exitCode: null, signal: "SIGTERM", stdout: "", stderr: "", stdoutNextOffset: 12, stderrNextOffset: 0 }
        : running(read),
    );
    const result = await boat.client.execCommand(
      "bx_cmd",
      { command: "pos-nightly-export", timeoutSeconds: 60 },
      { timeoutMs: 120, pollMs: 10 },
    );
    expect(boat.posts).toMatchObject([{ command: "pos-nightly-export", detached: true, timeoutSeconds: 60 }]);
    expect(boat.stops).toEqual(["41"]);
    expect(result).toMatchObject({ exitCode: 124, timedOut: true, stdout: "step 1 done\n" });
    expect(boat.offsets.slice(0, 2)).toEqual(["0", "12"]);

    const finished = commandBoat(
      (read, stopped) =>
        stopped
          ? { status: "exited", exitCode: 0, stdout: "", stderr: "", stdoutNextOffset: 12, stderrNextOffset: 0 }
          : running(read),
      { running: false, signaled: false },
    );
    expect(
      await finished.client.execCommand("bx_cmd", { command: "pos-export", timeoutSeconds: 60 }, { timeoutMs: 120, pollMs: 10 }),
    ).toMatchObject({ exitCode: 0, timedOut: false, stdout: "step 1 done\n" });

    const shortPosts: Record<string, unknown>[] = [];
    const short = new BoatClient({
      apiKey: "boat_key",
      baseUrl: "https://boat.example/api/v1",
      fetch: async (_input, init) => {
        shortPosts.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return jsonResponse(shortPosts.length === 1 ? { exitCode: 0, stdout: "ok\n", stderr: "" } : { stdout: "", stderr: "" });
      },
    });
    expect(await short.execCommand("bx_cmd", { command: "true", timeoutSeconds: 10 })).toMatchObject({ exitCode: 0, stdout: "ok\n" });
    expect(shortPosts[0]).not.toHaveProperty("detached");
    await expect(short.execCommand("bx_cmd", { command: "true", timeoutSeconds: 10 })).rejects.toMatchObject({
      code: "command_status_unknown",
    });
  });

  test("an aborted command is stopped in the sandbox", async () => {
    const boat = commandBoat((read) => running(read));
    const controller = new AbortController();
    const pending = boat.client.execCommand(
      "bx_cmd",
      { command: "cua run_steps", detached: true, timeoutSeconds: 20 },
      { signal: controller.signal, pollMs: 10 },
    );
    setTimeout(() => controller.abort(new Error("turn cancelled")), 40);
    await expect(pending).rejects.toThrow("turn cancelled");
    expect(boat.stops).toEqual(["41"]);
  });

  test("a command whose exit status Boat lost is an error and never a success", async () => {
    const lost = commandBoat(() => ({ status: "lost", exitCode: null, stdout: "half\n", stderr: "" }));
    await expect(
      lost.client.execCommand("bx_cmd", { command: "pos-export", detached: true }, { pollMs: 10 }),
    ).rejects.toMatchObject({ name: "BoatError", code: "command_status_unknown", message: expect.stringContaining("lost track") });
    expect(lost.stops).toEqual(["41"]);

    const streamStops: string[] = [];
    const client = new BoatClient({
      apiKey: "boat_key",
      baseUrl: "https://boat.example/api/v1",
      fetch: async (input, init) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "POST" && url.endsWith("/commands")) return jsonResponse({ processId: 91, pid: 9191 });
        if (method === "DELETE" && url.endsWith("/commands/91")) {
          streamStops.push("91");
          return jsonResponse({ running: false, signaled: true });
        }
        if (method === "GET" && url.includes("/commands/91/stream")) {
          return ndjsonResponse([
            { type: "attached", processId: 91, stdoutOffset: 0, stderrOffset: 0 },
            { type: "stdout", data: "half\n", nextOffset: 5 },
            { type: "exit", status: "lost", exitCode: null },
          ]);
        }
        return jsonResponse({ error: `unexpected ${method} ${url}` }, 500);
      },
    });
    const session = createConnectionSession(createBoatConnection({ client, sandboxId: "bx_lost", persistent: false }));
    const res = await session.run({ command: "pos-export" });
    expect(res.exitCode).toBe(1);
    expect(res.stdout).toBe("half\n");
    expect(res.stderr).toContain("Boat did not report the command's exit code");
    await expect.poll(() => streamStops).toEqual(["91"]);
  });
});

describe("cua-driver images and multi-step calls", () => {
  const BIG_PNG = Buffer.concat([SAMPLE_PNG, Buffer.alloc(6_000, 7)]);
  const BIG_PNG_B64 = BIG_PNG.toString("base64");

  test("an image that the CLI prints inline is returned as a screenshot and never as tool data", async () => {
    const client = new BoatClient({
      apiKey: "boat_key",
      baseUrl: "https://boat.example/api/v1",
      fetch: async (input, init) => {
        const url = String(input);
        if (init?.method === "POST" && url.endsWith("/commands")) {
          return jsonResponse({
            exitCode: 0,
            stdout: JSON.stringify({
              snapshot_id: "s00000001",
              screenshot_png_b64: BIG_PNG_B64,
              screenshot_mime_type: "image/png",
              windows: [{ title: "Admin", thumbnail: BIG_PNG_B64 }],
            }),
            stderr: "",
            timedOut: false,
          });
        }
        return jsonResponse({ error: `unexpected ${url}` }, 500);
      },
    });
    const result = await createBoatCuaDriver(client, "bx_inline").getWindowState({ pid: 1, window_id: 2 });
    expect(result.screenshot?.mediaType).toBe("image/png");
    expect(result.screenshot?.bytes.equals(BIG_PNG)).toBe(true);
    expect(result.data).toEqual({
      snapshot_id: "s00000001",
      windows: [{ title: "Admin", thumbnail: "[inline data removed]" }],
    });
    expect(JSON.stringify(result.data)).not.toContain(BIG_PNG_B64.slice(0, 200));
    expect(result.rawText).not.toContain(BIG_PNG_B64.slice(0, 200));

    expect(stripCuaInlineImages({ ok: true, note: "short text stays", image_base64: "aGk=" })).toEqual({
      value: { ok: true, note: "short text stays" },
      image: { base64: "aGk=" },
    });
  });

  test("captureScreenshot: false removes the image inside the sandbox and reads nothing back", async () => {
    const commands: string[] = [];
    const client = new BoatClient({
      apiKey: "boat_key",
      baseUrl: "https://boat.example/api/v1",
      fetch: async (input, init) => {
        const url = String(input);
        if (init?.method === "POST" && url.endsWith("/commands")) {
          commands.push((JSON.parse(String(init.body)) as { command: string }).command);
          return jsonResponse({ exitCode: 0, stdout: JSON.stringify({ snapshot_id: "s00000002" }), stderr: "", timedOut: false });
        }
        return jsonResponse({ error: `unexpected ${url}` }, 500);
      },
    });
    const result = await createBoatCuaDriver(client, "bx_discard").call(
      "get_window_state",
      { pid: 1, window_id: 2 },
      { captureScreenshot: false },
    );
    expect(result.screenshot).toBeUndefined();
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatch(/--screenshot-out-file '(\/tmp\/teve-cua-[^']+\.img)'[\s\S]*\nrm -f '\1'\nexit \$rc$/);
    expect(commands[0]).not.toContain("teve-cua-image-written");
  });

  function stepsBoat(
    options: {
      status?: (stopped: boolean) => Record<string, unknown>;
      restartExitCode?: number;
      start?: Response;
    } = {},
  ) {
    const posts: { command: string; detached?: boolean }[] = [];
    const events: string[] = [];
    const client = new BoatClient({
      apiKey: "boat_key",
      baseUrl: "https://boat.example/api/v1",
      fetch: async (input, init) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "POST" && url.endsWith("/commands")) {
          const body = JSON.parse(String(init?.body)) as { command: string; detached?: boolean };
          posts.push(body);
          if (body.command.startsWith("rm -f ")) return jsonResponse({ exitCode: 0, stdout: "", stderr: "", timedOut: false });
          if (body.command === "systemctl --user restart cua-driver.service") {
            events.push("restart");
            const exitCode = options.restartExitCode ?? 0;
            return jsonResponse({ exitCode, stdout: "", stderr: exitCode ? "Failed to connect to bus" : "", timedOut: false });
          }
          return options.start?.clone() ?? jsonResponse({ processId: 55, pid: 5555 });
        }
        if (method === "GET" && url.includes("/commands/55")) {
          const stopped = events.includes("stop");
          return jsonResponse({
            processId: 55,
            stdout: "",
            stderr: "",
            ...(options.status?.(stopped) ?? { status: stopped ? "exited" : "running", exitCode: null }),
          });
        }
        if (method === "DELETE" && url.endsWith("/commands/55")) {
          events.push("stop");
          return jsonResponse({ running: false, signaled: true });
        }
        return jsonResponse({ error: `unexpected ${method} ${url}` }, 500);
      },
    });
    return { cua: createBoatCuaDriver(client, "bx_steps"), posts, events };
  }

  const STEPS = { steps: [{ tool: "click", args: { x: 1, y: 1 } }, { tool: "type_text", args: { text: "9.99" } }] };

  test("a run_steps call that runs out of time is stopped, and the daemon is restarted to end its steps", async () => {
    const boat = stepsBoat();
    await expect(boat.cua.runSteps(STEPS, { timeoutMs: 120 })).rejects.toMatchObject({
      name: "BoatError",
      code: "cua_driver_timeout",
      message: expect.stringMatching(/daemon was restarted, so no step still runs\..*read its state again before you retry/),
    });
    expect(boat.posts[0]).toMatchObject({ detached: true });
    expect(boat.posts[0]!.command).toContain("'run_steps'");
    expect(boat.posts[0]!.command).toContain('CUA_LIMIT="timeout -k 5 6"');
    // The daemon does not notice that its CLI was stopped. Only a restart ends the steps it holds.
    expect(boat.events).toEqual(["stop", "restart"]);
    await expect.poll(() => boat.posts.filter((post) => post.command.startsWith("rm -f ")).length).toBe(1);

    const stuck = stepsBoat({ restartExitCode: 1 });
    await expect(stuck.cua.runSteps(STEPS, { timeoutMs: 120 })).rejects.toMatchObject({
      code: "cua_driver_timeout",
      message: expect.stringMatching(/could not be restarted\. The daemon can run the steps it received for up to 60 more seconds\./),
    });
    expect(stuck.events).toEqual(["stop", "restart"]);
  });

  test("a run_steps call that is aborted, lost, or ended by the sandbox's own limit restarts the daemon", async () => {
    const aborted = stepsBoat();
    const controller = new AbortController();
    const pending = aborted.cua.runSteps(STEPS, { signal: controller.signal });
    setTimeout(() => controller.abort(new Error("turn cancelled")), 40);
    await expect(pending).rejects.toThrow("turn cancelled");
    expect(aborted.events).toEqual(["stop", "restart"]);

    const lost = stepsBoat({ status: () => ({ status: "lost", exitCode: null }) });
    await expect(lost.cua.runSteps(STEPS)).rejects.toMatchObject({ code: "command_status_unknown" });
    expect(lost.events).toEqual(["stop", "restart"]);

    const limited = stepsBoat({ status: () => ({ status: "exited", exitCode: 124 }) });
    await expect(limited.cua.runSteps(STEPS)).rejects.toMatchObject({ code: "cua_driver_timeout" });
    expect(limited.events).toEqual(["restart"]);

    const noAnswer = stepsBoat({ start: jsonResponse({ error: { code: "bad_gateway", message: "upstream" } }, 502) });
    await expect(noAnswer.cua.runSteps(STEPS)).rejects.toMatchObject({ name: "BoatError", status: 502 });
    expect(noAnswer.events).toEqual(["restart"]);
  });

  test("a call that Boat refused, a call that ended, and a single action leave the daemon alone", async () => {
    const refused = stepsBoat({ start: jsonResponse({ error: { code: "sandbox_not_running", message: "stopped" } }, 409) });
    await expect(refused.cua.runSteps(STEPS)).rejects.toMatchObject({ name: "BoatError", status: 409 });
    expect(refused.events).toEqual([]);

    const failed = stepsBoat({ status: () => ({ status: "exited", exitCode: 1, stderr: "step 2 failed" }) });
    await expect(failed.cua.runSteps(STEPS)).rejects.toThrow("step 2 failed");
    expect(failed.events).toEqual([]);

    const posts: { command: string; detached?: boolean }[] = [];
    let answer: Record<string, unknown> = { exitCode: 0, stdout: "{}", stderr: "", timedOut: false };
    const quick = createBoatCuaDriver(
      new BoatClient({
        apiKey: "boat_key",
        baseUrl: "https://boat.example/api/v1",
        fetch: async (_input, init) => {
          posts.push(JSON.parse(String(init?.body)) as { command: string; detached?: boolean });
          return jsonResponse(answer);
        },
      }),
      "bx_steps",
    );
    const click = { target: { kind: "desktop" as const, display_id: "primary" }, x: 1, y: 1 };
    await quick.click(click);
    expect(posts[0]).not.toHaveProperty("detached");
    expect(posts[0]!.command).not.toContain("CUA_LIMIT");

    answer = { exitCode: null, stdout: "", stderr: "", timedOut: true };
    await expect(quick.click(click)).rejects.toMatchObject({
      code: "cua_driver_timeout",
      message: expect.stringContaining("The daemon can still finish this one action."),
    });
    expect(posts.some((post) => post.command.includes("systemctl"))).toBe(false);
  });
});

describe("BoatSandboxConnection streaming, files, and fallbacks", () => {
  test("spawn streams NDJSON across reconnect frames and supports kill() / AbortSignal", async () => {
    const streamCalls: string[] = [];
    const stoppedProcesses: string[] = [];

    let postCount = 0;
    const client = new BoatClient({
      apiKey: "boat_key",
      baseUrl: "https://boat.example/api/v1",
      fetch: async (input, init) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "POST" && url.endsWith("/commands")) {
          postCount++;
          const body = JSON.parse(String(init?.body)) as { command: string; env?: Record<string, string>; detached?: boolean };
          expect(body.detached).toBe(true);
          expect(body.env?.AI_AGENT).toBe("eve");
          if (postCount === 1) expect(body.env?.EXTRA).toBe("yes");
          expect(body.command).toContain("cd '/home/user/workspace' && exec bash -lc");
          return jsonResponse({ processId: 77, pid: 4321 });
        }
        if (method === "GET" && url.includes("/commands/77/stream")) {
          streamCalls.push(url);
          if (streamCalls.length === 1) {
            return ndjsonResponse([
              { type: "attached", processId: 77, stdoutOffset: 0, stderrOffset: 0 },
              { type: "stdout", data: "part1-", nextOffset: 6 },
              { type: "heartbeat" },
              { type: "reconnect", stdoutOffset: 6, stderrOffset: 0 },
            ]);
          }
          return ndjsonResponse([
            { type: "attached", processId: 77, stdoutOffset: 6, stderrOffset: 0 },
            { type: "stdout", data: "part2\n", nextOffset: 12 },
            { type: "stderr", data: "warn\n", nextOffset: 5 },
            { type: "exit", status: "exited", exitCode: 0, stdoutOffset: 12, stderrOffset: 5 },
          ]);
        }
        if (method === "DELETE" && url.endsWith("/commands/77")) {
          stoppedProcesses.push("77");
          return jsonResponse({ ok: true });
        }
        return jsonResponse({ error: `unexpected ${method} ${url}` }, 500);
      },
    });

    const conn = createBoatConnection({ client, sandboxId: "bx_1", persistent: true });
    const session = createConnectionSession(conn);
    expect(isBoatSandboxSession(session)).toBe(true);
    expect(session.resolvePath("notes.txt")).toBe(`${BOAT_DEFAULT_WORKSPACE_ROOT}/notes.txt`);

    const result = await session.run({ command: "echo hi", env: { EXTRA: "yes" } });
    expect(result).toEqual({ exitCode: 0, stdout: "part1-part2\n", stderr: "warn\n" });
    expect(streamCalls).toHaveLength(2);
    expect(streamCalls[1]).toContain("stdoutOffset=6");

    await expect(session.spawn({ command: "cat", stdin: true })).rejects.toThrow(/stdin/i);

    const proc = await session.spawn({ command: "sleep 60" });
    await proc.kill();
    expect(stoppedProcesses).toEqual(["77"]);
  });

  test("spawn falls back to status polling when /stream returns 501", async () => {
    let polls = 0;
    const client = new BoatClient({
      apiKey: "boat_key",
      baseUrl: "https://boat.example/api/v1",
      fetch: async (input, init) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "POST" && url.endsWith("/commands")) {
          return jsonResponse({ processId: 88, pid: 5555 });
        }
        if (method === "GET" && url.includes("/commands/88/stream")) {
          return jsonResponse({ error: "not implemented" }, 501);
        }
        if (method === "GET" && url.includes("/commands/88")) {
          polls++;
          if (polls === 1) {
            return jsonResponse({
              processId: 88,
              status: "running",
              exitCode: null,
              stdout: "chunk1\n",
              stderr: "",
              stdoutNextOffset: 7,
              stderrNextOffset: 0,
              more: true,
            });
          }
          return jsonResponse({
            processId: 88,
            status: "exited",
            exitCode: 0,
            stdout: "chunk2\n",
            stderr: "",
            stdoutNextOffset: 14,
            stderrNextOffset: 0,
          });
        }
        return jsonResponse({ error: `unexpected ${method} ${url}` }, 500);
      },
    });

    const session = createConnectionSession(createBoatConnection({ client, sandboxId: "bx_2", persistent: false }));
    const res = await session.run({ command: "echo poll" });
    expect(res).toEqual({ exitCode: 0, stdout: "chunk1\nchunk2\n", stderr: "" });
    expect(polls).toBe(2);
  });

  test("readFile, writeFiles, and removePath handle empty files, missing files, dirs, >5 MiB signed URLs, and external paths", async () => {
    const files = new Map<string, Buffer>([
      ["/home/user/workspace/empty.txt", Buffer.alloc(0)],
      ["/home/user/workspace/hello.txt", Buffer.from("hello boat\n")],
    ]);
    const foldersCreated: string[] = [];
    const signedUploads = new Map<string, Uint8Array>();
    const commandWrites: { command: string; stdin?: string }[] = [];

    const client = new BoatClient({
      apiKey: "boat_key",
      baseUrl: "https://boat.example/api/v1",
      fetch: async (input, init) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url === "https://signed.boat.example/download/big.bin") {
          return binaryResponse(Buffer.from("BIG_CONTENT"), "application/octet-stream");
        }
        if (url === "https://signed.boat.example/upload/big.bin" && method === "PUT") {
          const bytes = new Uint8Array(await new Response(init?.body ?? null).arrayBuffer());
          signedUploads.set("/home/user/workspace/big.bin", bytes);
          return new Response(null, { status: 200 });
        }
        if (method === "GET" && url.includes("/files?")) {
          const target = new URL(url).searchParams.get("path")!;
          if (target === "/home/user/workspace/dir") {
            return jsonResponse({ code: "is_directory", message: "Path is a directory" }, 400);
          }
          if (target === "/home/user/workspace/big.bin") {
            return jsonResponse({ code: "file_too_large", message: "Too large" }, 413);
          }
          const found = files.get(target);
          if (!found) return jsonResponse({ code: "file_not_found", message: "No such file" }, 400);
          return jsonResponse({ content: found.toString("base64"), encoding: "base64", size: found.byteLength });
        }
        if (method === "POST" && url.endsWith("/files/download-url")) {
          return jsonResponse({ url: "https://signed.boat.example/download/big.bin", method: "GET", path: "/home/user/workspace/big.bin" });
        }
        if (method === "POST" && url.endsWith("/files/upload-url")) {
          return jsonResponse({ url: "https://signed.boat.example/upload/big.bin", method: "PUT", path: "/home/user/workspace/big.bin" });
        }
        if (method === "POST" && url.endsWith("/files/folder")) {
          const body = JSON.parse(String(init?.body)) as { path: string };
          foldersCreated.push(body.path);
          return jsonResponse({ ok: true });
        }
        if (method === "PUT" && url.endsWith("/files")) {
          const body = JSON.parse(String(init?.body)) as { path: string; content: string };
          files.set(body.path, Buffer.from(body.content, "base64"));
          return jsonResponse({ ok: true });
        }
        if (method === "DELETE" && url.includes("/files?")) {
          const target = new URL(url).searchParams.get("path")!;
          if (!files.has(target)) return jsonResponse({ code: "file_not_found", message: "No such file" }, 400);
          files.delete(target);
          return jsonResponse({ ok: true });
        }
        if (method === "POST" && url.endsWith("/commands")) {
          const body = JSON.parse(String(init?.body)) as { command: string; stdin?: string };
          commandWrites.push(body);
          if (body.command.includes("/etc/missing")) {
            return jsonResponse({ exitCode: 44, stdout: "", stderr: "", timedOut: false });
          }
          if (body.command.includes("/etc/hosts")) {
            const hosts = Buffer.from("127.0.0.1 localhost\n");
            return jsonResponse({
              exitCode: 0,
              stdout: `${hosts.byteLength}\n${hosts.toString("base64")}`,
              stderr: "",
              timedOut: false,
            });
          }
          if (body.command.includes("/var/log/pos/export.csv")) {
            return jsonResponse({
              exitCode: 0,
              stdout: `200000\n${Buffer.alloc(36_000, 65).toString("base64")}`,
              stderr: "",
              timedOut: false,
            });
          }
          return jsonResponse({ exitCode: 0, stdout: "", stderr: "", timedOut: false });
        }
        return jsonResponse({ error: `unexpected ${method} ${url}` }, 500);
      },
    });

    const session = createConnectionSession(createBoatConnection({ client, sandboxId: "bx_files", persistent: false }));

    expect(await session.readTextFile({ path: "empty.txt" })).toBe("");
    expect(await session.readTextFile({ path: "hello.txt" })).toBe("hello boat\n");
    expect(await session.readTextFile({ path: "missing.txt" })).toBeNull();
    await expect(session.readTextFile({ path: "dir" })).rejects.toThrow(/EISDIR/i);

    expect(await session.readTextFile({ path: "big.bin" })).toBe("BIG_CONTENT");

    expect(await session.readTextFile({ path: "/etc/hosts" })).toBe("127.0.0.1 localhost\n");
    expect(await session.readTextFile({ path: "/etc/missing" })).toBeNull();
    await expect(session.readTextFile({ path: "/var/log/pos/export.csv" })).rejects.toThrow(
      /Boat returned 36000 of 200000 bytes/,
    );

    const largeBytes = new Uint8Array(5 * 1024 * 1024 + 16);
    largeBytes.fill(65);
    await session.writeFiles({
      files: [
        { path: "nested/sub/a.txt", content: Buffer.from("alpha") },
        { path: "big.bin", content: largeBytes },
        { path: "/opt/pos/config.json", content: Buffer.from('{"ok":true}') },
      ],
    });
    expect(foldersCreated).toContain("/home/user/workspace/nested/sub");
    expect(files.get("/home/user/workspace/nested/sub/a.txt")?.toString()).toBe("alpha");
    expect(signedUploads.get("/home/user/workspace/big.bin")?.byteLength).toBe(largeBytes.byteLength);
    expect(commandWrites.some((c) => c.command.includes("/opt/pos/config.json") && c.stdin === Buffer.from('{"ok":true}').toString("base64"))).toBe(true);

    await session.removePath({ path: "nested/sub/a.txt" });
    expect(files.has("/home/user/workspace/nested/sub/a.txt")).toBe(false);
    await expect(session.removePath({ path: "nested/sub/a.txt", force: false })).rejects.toThrow(/not found/i);
    await session.removePath({ path: "nested/sub/a.txt", force: true });
  });
});

describe("BoatSandbox provider lifecycles and Saved Snapshot templates", () => {
  test.each([
    { kind: "tool-session", ttlSeconds: null, createTtl: 3600, resumeTtl: 3600 },
    { kind: "tool-session", ttlSeconds: 120, createTtl: 120, resumeTtl: 120 },
    { kind: "tool-session", ttlSeconds: undefined, createTtl: 3600, resumeTtl: undefined },
    { kind: "session", ttlSeconds: null, createTtl: null, resumeTtl: null },
  ] as const)("sends the expected TTL for $kind with ttlSeconds=$ttlSeconds", async ({
    kind, ttlSeconds, createTtl, resumeTtl,
  }) => {
    const boat = fakeBoat();
    const impl = createBoatSandboxImplementation({ ...boat.config, ttlSeconds });
    const ctx = { ...sessionCtx("teve:coder:retention"), kind };
    const { state } = await impl.start(ctx, undefined, {});
    expect(boat.creates()[0]?.body?.ttlSeconds).toBe(createTtl);

    boat.sandboxes.get(state.sandboxId)!.state = "archived";
    await impl.start(ctx, undefined, {});
    boat.sandboxes.get(state.sandboxId)!.state = "archived";
    await impl.resume(ctx, {}, state);

    const resumes = boat.calls.filter((call) => call.method === "POST" && call.path.endsWith("/resume"));
    expect(resumes.map((call) => call.body?.ttlSeconds)).toEqual([resumeTtl, resumeTtl]);
  });

  test("reports invalid recorded data with eve's recovery messages", async () => {
    const boat = fakeBoat();
    const impl = createBoatSandboxImplementation(boat.config);
    const ctx = sessionCtx("teve:coder:invalid");
    await expect(impl.start(ctx, undefined, { snapshotName: 1 } as never)).rejects.toThrow(
      invalidPreparedSandboxArtifactError("Boat sandbox").message,
    );
    await expect(impl.resume(ctx, {}, {} as never)).rejects.toThrow(
      invalidSandboxSessionStateError("Boat sandbox").message,
    );
    expect(boat.calls).toEqual([]);
  });

  test.each([
    { mode: "a session sandbox", open: undefined },
    { mode: "a machineKey machine", open: { machineKey: "missing-template" } },
  ])("reports a missing prepared snapshot for $mode", async ({ open }) => {
    const boat = fakeBoat();
    const { binding } = mapBindingStore();
    const impl = createBoatSandboxImplementation({ ...boat.config, binding });
    const started = impl.start(sessionCtx("teve:coder:missing-template"), open, { snapshotName: "snap_missing" });
    await expect(started).rejects.toBeInstanceOf(SandboxTemplateNotProvisionedError);
    await expect(started).rejects.toMatchObject({
      providerName: "boat",
      templateKey: "snap_missing",
      cause: expect.objectContaining({ status: 404, code: "snapshot_not_found" }),
    });
  });

  test("preserves the Boat error for a missing snapshot from the environment", async () => {
    const boat = fakeBoat();
    const impl = createBoatSandboxImplementation({ ...boat.config, from: "snap_missing" });
    const started = impl.start(sessionCtx("teve:coder:missing-base"), undefined, {});
    await expect(started).rejects.toBeInstanceOf(BoatError);
    await expect(started).rejects.toMatchObject({ status: 404, code: "snapshot_not_found" });

    const named = impl.start(sessionCtx("teve:coder:missing-base-2"), undefined, { snapshotName: "snap_missing" });
    await expect(named).rejects.toBeInstanceOf(BoatError);
    await expect(named).rejects.toMatchObject({ status: 404, code: "snapshot_not_found" });
  });

  test("preserves the Boat error when starting a machine fails during resume", async () => {
    const boat = fakeBoat({ resume: "snapshot_not_found" });
    const impl = createBoatSandboxImplementation(boat.config);
    const ctx = sessionCtx("teve:coder:missing-machine-snapshot");
    const open = { machineKey: "resume-error" };
    const artifact = { snapshotName: "snap_prepared" };
    const { state } = await impl.start(ctx, open, artifact);
    boat.sandboxes.get(state.sandboxId)!.state = "archived";

    const started = impl.start(ctx, open, artifact);
    await expect(started).rejects.toBeInstanceOf(BoatError);
    await expect(started).rejects.toMatchObject({ status: 404, code: "snapshot_not_found" });
  });

  test("persistent machineKey is shared by workers, survives session end and sandbox.delete(), and follows an owner's reset", async () => {
    const boat = fakeBoat();
    const { store: bindingStore, binding } = mapBindingStore();
    const workerA = createBoatSandboxImplementation({ ...boat.config, binding });
    const workerB = createBoatSandboxImplementation({ ...boat.config, binding });
    const ctx1 = sessionCtx("teve:agent:thread-1");
    const ctx2 = sessionCtx("teve:agent:thread-2");
    const labels = { agent: "ag_desktop", source: "my-app" };
    const open = { machineKey: "ag_desktop", matchLabels: labels };
    const key = boatIdempotencyKey(labels);

    const emptyFiles = {
      list: async () => [] as string[],
      read: async () => new Uint8Array(),
      readText: async () => "",
      exists: async () => false,
    };
    const artifact = await workerA.prepare({
      files: emptyFiles,
      isEmpty: true,
      storagePath: "/tmp",
      log: () => undefined,
      populate: async () => undefined,
      resolveProjectPath: (p) => p,
      resourcesDirectory: async () => undefined,
      templateKey: () => "unused",
    });
    expect(artifact).toEqual({});

    const started1 = await workerA.start(ctx1, open, artifact);
    expect(started1.state).toMatchObject({
      sandboxId: "bx_1",
      mode: "machine",
      persistent: true,
      machineKey: "ag_desktop",
      visibility: "private",
      onIdle: "keep",
      onEnd: "keep",
      onDelete: "detach",
    });
    expect(boat.creates()).toMatchObject([{ idempotencyKey: key, body: { visibility: "private", labels } }]);
    expect(bindingStore.get("ag_desktop")).toBe("bx_1");

    const started2 = await workerB.start(ctx2, open, artifact);
    expect(started2.state.sandboxId).toBe("bx_1");

    await workerA.onSessionIdle!(ctx1, started1.state, {});
    await workerA.onSessionEnd(ctx1, started1.state, { reason: "completed" });
    await workerA.onSessionEnd(ctx1, started1.state, { reason: "deleted" });
    expect(boat.count("POST", "/stop")).toBe(0);
    expect(boat.sandboxes.has("bx_1")).toBe(true);
    expect(bindingStore.get("ag_desktop")).toBe("bx_1");

    await expect(workerA.start(ctx1, { ...open, onDelete: "delete" }, artifact)).rejects.toThrow(
      /refuses onDelete: "delete"/,
    );
    await expect(workerA.start(ctx1, { ...open, onEnd: "delete" }, artifact)).rejects.toThrow(
      /refuses onEnd: "delete"/,
    );
    const staleState = { ...started1.state, onEnd: "delete" as const, onDelete: "delete" as const };
    await workerB.onSessionEnd(ctx1, staleState, { reason: "completed" });
    await workerB.onSessionEnd(ctx1, staleState, { reason: "deleted" });
    expect(boat.sandboxes.has("bx_1")).toBe(true);

    boat.sandboxes.get("bx_1")!.state = "archived";
    await workerB.resume(ctx1, artifact, started1.state);
    expect(boat.sandboxes.get("bx_1")!.state).toBe("ready");

    boat.sandboxes.get("bx_1")!.state = "error";
    await workerA.resume(ctx2, artifact, started2.state);
    expect(boat.sandboxes.get("bx_1")!.state).toBe("ready");
    boat.sandboxes.get("bx_1")!.state = "error";
    const started3 = await workerB.start(sessionCtx("teve:agent:thread-3"), open, artifact);
    expect(started3.state.sandboxId).toBe("bx_1");
    expect(bindingStore.get("ag_desktop")).toBe("bx_1");
    expect(boat.creates()).toHaveLength(1);

    await resetPersistentBoatMachine(boat.client(), { key: "ag_desktop", binding, matchLabels: labels });
    expect(boat.sandboxes.size).toBe(0);
    expect(bindingStore.has("ag_desktop")).toBe(false);

    await expect(workerB.resume(ctx2, artifact, started2.state)).rejects.toSatisfy(SandboxSessionGoneError.is);
    const restarted = await workerB.start(ctx2, open, artifact);
    expect(restarted.state.sandboxId).toBe("bx_2");
    expect(boat.creates().map((call) => call.idempotencyKey)).toEqual([key, key, `${key}-1`]);

    await expect(workerA.resume(ctx1, artifact, started1.state)).rejects.toSatisfy(SandboxSessionGoneError.is);
    expect((await workerA.start(ctx1, open, artifact)).state.sandboxId).toBe("bx_2");
    expect(boat.sandboxes.size).toBe(1);
  });

  test("two workers that race to start one sandbox get the same one, with no binding store", async () => {
    const boat = fakeBoat({ createDelayMs: 30 });
    const workerA = createBoatSandboxImplementation(boat.config);
    const workerB = createBoatSandboxImplementation(boat.config);
    const open = { machineKey: "ag_race" };
    const [a, b] = await Promise.all([
      workerA.start(sessionCtx("teve:agent:t1"), open, {}),
      workerB.start(sessionCtx("teve:agent:t2"), open, {}),
    ]);
    expect([a.state.sandboxId, b.state.sandboxId]).toEqual(["bx_1", "bx_1"]);
    expect(boat.sandboxes.size).toBe(1);
    const machineKeys = boat.creates().map((call) => call.idempotencyKey);
    expect(new Set(machineKeys).size).toBe(1);
    expect(machineKeys.length).toBeGreaterThan(2);

    const before = boat.creates().length;
    const workerC = createBoatSandboxImplementation(boat.config);
    expect((await workerC.start(sessionCtx("teve:agent:t3"), open, {})).state.sandboxId).toBe("bx_1");
    expect(boat.creates()).toHaveLength(before);

    const sessionBoat = fakeBoat({ createDelayMs: 30 });
    const ctx = sessionCtx("teve:coder:shared-session");
    const [first, second] = await Promise.all([
      createBoatSandboxImplementation(sessionBoat.config).start(ctx, undefined, {}),
      createBoatSandboxImplementation(sessionBoat.config).start(ctx, undefined, {}),
    ]);
    expect(first.state.sandboxId).toBe(second.state.sandboxId);
    expect(sessionBoat.sandboxes.size).toBe(1);
  });

  test("a persistent machine is private: created private, unshared when found shared, refused when attached shared", async () => {
    const boat = fakeBoat();
    const worker = createBoatSandboxImplementation(boat.config);
    const ctx = sessionCtx("teve:agent:private-1");
    const started = await worker.start(ctx, { machineKey: "ag_private" }, {});
    expect(boat.creates()[0]!.body).toMatchObject({ visibility: "private" });
    boat.sandboxes.get("bx_1")!.visibility = "shared";
    await createBoatSandboxImplementation(boat.config).start(sessionCtx("teve:agent:private-2"), { machineKey: "ag_private" }, {});
    expect(boat.count("POST", "/unshare")).toBe(1);
    expect(boat.sandboxes.get("bx_1")!.visibility).toBe("private");
    boat.sandboxes.get("bx_1")!.visibility = "shared";
    await worker.resume(ctx, {}, started.state);
    expect(boat.count("POST", "/unshare")).toBe(2);

    const locked = fakeBoat({ unshare: "forbidden" });
    await createBoatSandboxImplementation(locked.config).start(sessionCtx("teve:agent:locked-1"), { machineKey: "ag_locked" }, {});
    locked.sandboxes.get("bx_1")!.visibility = "shared";
    await expect(
      createBoatSandboxImplementation(locked.config).start(sessionCtx("teve:agent:locked-2"), { machineKey: "ag_locked" }, {}),
    ).rejects.toMatchObject({ name: "BoatError", code: "sandbox_shared", status: 403 });

    const attached = fakeBoat();
    attached.sandboxes.set("bx_ext", { id: "bx_ext", state: "ready", labels: {}, createdAt: "2026-12-01T00:00:00Z", visibility: "shared" });
    const attachWorker = createBoatSandboxImplementation(attached.config);
    await expect(attachWorker.start(sessionCtx("teve:ops:a1"), { sandboxId: "bx_ext" }, {})).rejects.toMatchObject({
      name: "BoatError",
      code: "sandbox_shared",
    });
    expect(attached.count("POST", "/unshare")).toBe(0);
    const opted = await attachWorker.start(sessionCtx("teve:ops:a2"), { sandboxId: "bx_ext", visibility: "shared" }, {});
    expect(opted.state).toMatchObject({ mode: "attached", visibility: "shared" });
    attached.sandboxes.get("bx_ext")!.visibility = "private";
    const privateAttach = await attachWorker.start(sessionCtx("teve:ops:a3"), { sandboxId: "bx_ext" }, {});
    attached.sandboxes.get("bx_ext")!.visibility = "shared";
    await expect(attachWorker.resume(sessionCtx("teve:ops:a3"), {}, privateAttach.state)).rejects.toMatchObject({
      code: "sandbox_shared",
    });
  });

  test("a machine whose snapshot data Boat deleted ends its sessions and is replaced", async () => {
    const boat = fakeBoat();
    const { store, binding } = mapBindingStore();
    const worker = createBoatSandboxImplementation({ ...boat.config, binding });
    const ctx = sessionCtx("teve:agent:expired-1");
    const open = { machineKey: "ag_expired" };
    const started = await worker.start(ctx, open, {});

    Object.assign(boat.sandboxes.get("bx_1")!, { state: "archived", dataExpiredAt: "2026-12-01T00:00:00Z" });
    await expect(worker.resume(ctx, {}, started.state)).rejects.toSatisfy(SandboxSessionGoneError.is);
    expect(boat.count("POST", "/resume")).toBe(0);
    expect(store.has("ag_expired")).toBe(false);

    const restarted = await worker.start(ctx, open, {});
    expect(restarted.state.sandboxId).toBe("bx_2");
    expect(store.get("ag_expired")).toBe("bx_2");

    const lagging = fakeBoat({ resume: "data_expired" });
    const laggingStore = mapBindingStore();
    const laggingWorker = createBoatSandboxImplementation({ ...lagging.config, binding: laggingStore.binding });
    const laggingStart = await laggingWorker.start(ctx, open, {});
    lagging.sandboxes.get("bx_1")!.state = "archived";
    await expect(laggingWorker.resume(ctx, {}, laggingStart.state)).rejects.toSatisfy(SandboxSessionGoneError.is);
    expect(laggingStore.store.has("ag_expired")).toBe(false);

    await expect(worker.start(sessionCtx("teve:ops:expired-2"), { sandboxId: "bx_1" }, {})).rejects.toSatisfy(
      SandboxSessionGoneError.is,
    );
  });

  test("the cuaDriver settings of open() survive a resume on another worker", async () => {
    const boat = fakeBoat();
    boat.sandboxes.set("bx_cua", { id: "bx_cua", state: "ready", labels: {}, createdAt: "2026-12-01T00:00:00Z" });
    const commands: { command: string; stdin?: string }[] = [];
    const config = {
      ...boat.config,
      fetch: (async (input, init) => {
        if (init?.method === "POST" && String(input).endsWith("/commands")) {
          commands.push(JSON.parse(String(init.body)) as { command: string; stdin?: string });
          return jsonResponse({ exitCode: 0, stdout: JSON.stringify({ effect: "confirmed" }), stderr: "", timedOut: false });
        }
        return boat.config.fetch(input, init);
      }) as typeof fetch,
    };
    const ctx = sessionCtx("teve:agent:cua-resume");
    const started = await createBoatSandboxImplementation(config).start(
      ctx,
      {
        sandboxId: "bx_cua",
        cuaDriver: { binaryPath: "/opt/pos/cua-driver", socketPath: "/run/pos/cua.sock", session: "pos-desk", maxScreenshotBytes: 123_456 },
      },
      {},
    );
    expect(started.state).toMatchObject({
      cuaSession: "pos-desk",
      cuaBinaryPath: "/opt/pos/cua-driver",
      cuaSocketPath: "/run/pos/cua.sock",
      cuaMaxScreenshotBytes: 123_456,
    });

    const recorded = JSON.parse(JSON.stringify(started.state)) as BoatSandboxSessionState;
    const resumed = createConnectionSession(await createBoatSandboxImplementation(config).resume(ctx, {}, recorded));
    if (!isBoatSandboxSession(resumed)) throw new Error("expected a Boat sandbox session");
    expect(resumed.cua.session).toBe("pos-desk");
    await resumed.cua.click({ target: { kind: "desktop", display_id: "primary" }, x: 10, y: 20 });
    expect(commands).toHaveLength(1);
    expect(commands[0]!.command).toContain("CUA_BIN='/opt/pos/cua-driver'");
    expect(commands[0]!.command).toContain("CUA_SOCK='/run/pos/cua.sock'");
    expect(JSON.parse(commands[0]!.stdin!)).toMatchObject({ session: "pos-desk" });
  });

  test("attached sandboxId wakes archived VM and detaches without deleting on end or delete", async () => {
    let state = "archived";
    const deleted: string[] = [];
    const impl = createBoatSandboxImplementation({
      apiKey: "boat_key",
      baseUrl: "https://boat.example/api/v1",
      pollMs: 5,
      fetch: async (input, init) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url.endsWith("/sandboxes/bx_ext1")) {
          return jsonResponse({ sandbox: { id: "bx_ext1", state } });
        }
        if (method === "POST" && url.endsWith("/sandboxes/bx_ext1/resume")) {
          state = "ready";
          return jsonResponse({ sandbox: { id: "bx_ext1", state } }, 202);
        }
        if (method === "POST" && url.endsWith("/files/folder")) {
          return jsonResponse({ ok: true });
        }
        if (method === "DELETE") {
          deleted.push(url);
          return jsonResponse({ ok: true });
        }
        return jsonResponse({ error: `unexpected ${method} ${url}` }, 500);
      },
    });

    const ctx = {
      kind: "session" as const,
      storagePath: "/tmp",
      resolveProjectPath: (p: string) => p,
      session: { id: "teve:ops:s1", auth: { current: null, initiator: null }, turn: { id: "t1", sequence: 0 } },
    };
    const started = await impl.start(ctx, { sandboxId: "bx_ext1" }, {});
    expect(state).toBe("ready");
    expect(started.state).toMatchObject({ mode: "attached", persistent: true, onDelete: "detach", onEnd: "keep" });

    await impl.onSessionEnd(ctx, started.state, { reason: "completed" });
    await impl.onSessionEnd(ctx, started.state, { reason: "deleted" });
    expect(deleted).toEqual([]);
  });

  test("session-scoped BoatSandbox stops on idle and deletes on session end", async () => {
    const sandboxes = new Map<string, { id: string; state: string; labels: Record<string, string> }>();
    const stopped: string[] = [];
    const deleted: string[] = [];
    const impl = createBoatSandboxImplementation({
      apiKey: "boat_key",
      baseUrl: "https://boat.example/api/v1",
      namespace: "test-ns",
      pollMs: 5,
      fetch: async (input, init) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url.includes("/sandboxes?")) {
          return jsonResponse({ sandboxes: [...sandboxes.values()] });
        }
        if (method === "POST" && url.endsWith("/sandboxes")) {
          const body = JSON.parse(String(init?.body)) as { labels?: Record<string, string> };
          const rec = { id: "bx_sess_1", state: "ready", labels: body.labels ?? {} };
          sandboxes.set(rec.id, rec);
          return jsonResponse({ sandbox: rec }, 202);
        }
        if (method === "POST" && url.endsWith("/files/folder")) {
          return jsonResponse({ ok: true });
        }
        if (method === "GET" && url.endsWith("/sandboxes/bx_sess_1")) {
          const rec = sandboxes.get("bx_sess_1");
          return rec ? jsonResponse({ sandbox: rec }) : jsonResponse({ error: "not found" }, 404);
        }
        if (method === "POST" && url.endsWith("/stop")) {
          stopped.push("bx_sess_1");
          return jsonResponse({ sandbox: { id: "bx_sess_1", state: "archived" } }, 200);
        }
        if (method === "DELETE" && url.endsWith("/sandboxes/bx_sess_1")) {
          deleted.push("bx_sess_1");
          sandboxes.delete("bx_sess_1");
          return jsonResponse({ ok: true });
        }
        return jsonResponse({ error: `unexpected ${method} ${url}` }, 500);
      },
    });

    const ctx = {
      kind: "session" as const,
      storagePath: "/tmp",
      resolveProjectPath: (p: string) => p,
      session: { id: "teve:coder:ephemeral-1", auth: { current: null, initiator: null }, turn: { id: "t1", sequence: 0 } },
    };
    const started = await impl.start(ctx, undefined, {});
    expect(started.state).toMatchObject({
      sandboxId: "bx_sess_1",
      mode: "session",
      persistent: false,
      onIdle: "stop",
      onEnd: "delete",
      onDelete: "delete",
    });

    await impl.onSessionIdle!(ctx, started.state, {});
    expect(stopped).toEqual(["bx_sess_1"]);

    await impl.onSessionEnd(ctx, started.state, { reason: "completed" });
    expect(deleted).toEqual(["bx_sess_1"]);
  });

  test("prepare() saves and reuses a Boat Saved Snapshot and deletes the temporary builder", async () => {
    const snapshots = new Map<string, { name: string; status: string; snapshotId: string }>();
    const deletedBuilders: string[] = [];
    let populated = 0;

    const impl = createBoatSandboxImplementation({
      apiKey: "boat_key",
      baseUrl: "https://boat.example/api/v1",
      pollMs: 5,
      fetch: async (input, init) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url.includes("/saved-snapshots/")) {
          const name = decodeURIComponent(url.split("/saved-snapshots/")[1]!);
          const snap = snapshots.get(name);
          return snap ? jsonResponse({ snapshot: snap }) : jsonResponse({ error: "not found" }, 404);
        }
        if (method === "POST" && url.endsWith("/saved-snapshots")) {
          const body = JSON.parse(String(init?.body)) as { name: string; sandboxId: string };
          const snap = { name: body.name, status: "ready", snapshotId: "snap_boat_1" };
          snapshots.set(body.name, snap);
          return jsonResponse({ status: "saving", snapshot: { ...snap, status: "saving" } }, 202);
        }
        if (method === "POST" && url.endsWith("/sandboxes")) {
          return jsonResponse({ sandbox: { id: "bx_builder_1", state: "ready" } }, 202);
        }
        if (method === "GET" && url.endsWith("/sandboxes/bx_builder_1")) {
          return jsonResponse({ sandbox: { id: "bx_builder_1", state: "ready" } });
        }
        if (method === "POST" && url.endsWith("/files/folder")) {
          return jsonResponse({ ok: true });
        }
        if (method === "DELETE" && url.endsWith("/sandboxes/bx_builder_1")) {
          deletedBuilders.push("bx_builder_1");
          return jsonResponse({ ok: true });
        }
        return jsonResponse({ error: `unexpected ${method} ${url}` }, 500);
      },
    });

    const prepareCtx = {
      files: {
        list: async () => [] as string[],
        read: async () => new Uint8Array(),
        readText: async () => "",
        exists: async () => false,
      },
      isEmpty: false,
      storagePath: "/tmp",
      log: () => undefined,
      populate: async () => {
        populated++;
      },
      resolveProjectPath: (p: string) => p,
      resourcesDirectory: async () => undefined,
      templateKey: () => "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
    };

    const first = await impl.prepare(prepareCtx);
    expect(first).toEqual({
      snapshotName: "teve-tpl-abcdef0123456789abcdef0123456789",
      snapshotId: "snap_boat_1",
    });
    expect(populated).toBe(1);
    expect(deletedBuilders).toEqual(["bx_builder_1"]);

    const second = await impl.prepare(prepareCtx);
    expect(second).toEqual(first);
    expect(populated).toBe(1);
  });

  test("computerScreenshot projects JPEG into toolArtifacts and redacts raw base64 even without storage", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "teve-boat-media-"));
    const store = localToolArtifactStore(dir);
    const scope = artifactScope("boat-test", "default", "teve:agent:s1", "run1");
    const target = { store, scope, expiresAt: Date.now() + 60_000 };
    const output = {
      sandboxId: "bx_1",
      width: 1280,
      height: 720,
      activeWindow: "Admin Portal",
      mediaType: "image/jpeg" as const,
      screenshotBase64: SAMPLE_JPEG.toString("base64"),
    };
    const ctx = { callId: "c1", toolName: "computer_screenshot", getSandbox: async () => undefined };
    const signal = new AbortController().signal;

    try {
      const withStore = await withToolMedia(true, () =>
        projectStoredToolResult(computerScreenshot, output, ctx, { target, claude: false, signal }),
      );
      expect(withStore.attachments).toHaveLength(1);
      expect(withStore.attachments![0]).toMatchObject({ kind: "media", mediaType: "image/jpeg", filename: "desktop.jpg" });
      expect(JSON.stringify(withStore)).not.toContain(output.screenshotBase64);
      expect(withStore.modelOutput).toMatchObject({
        type: "content",
        value: [
          { type: "text", text: 'Desktop screenshot captured (1280×720px). Active window: "Admin Portal".' },
          { type: "file", mediaType: "image/jpeg", filename: "desktop.jpg" },
        ],
      });

      const withoutStore = await withToolMedia(false, () =>
        projectStoredToolResult(computerScreenshot, output, ctx, { claude: false, signal }),
      );
      expect(withoutStore.attachments).toBeUndefined();
      expect(JSON.stringify(withoutStore)).not.toContain(output.screenshotBase64);
      expect(withoutStore.modelOutput).toEqual({
        type: "text",
        value:
          'Desktop screenshot captured (1280×720px). Active window: "Admin Portal". Inline screenshot vision requires worker toolArtifacts storage.',
      });
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

interface MockBoatSandbox {
  id: string;
  name?: string;
  state: string;
  labels: Record<string, string>;
  files: Map<string, Buffer>;
  x11Commands: string[];
  cuaCalls: { tool: string; args: Record<string, unknown> }[];
  desktopMints: number;
  updatedAt: string;
}

interface MockBoatServer {
  baseUrl: string;
  sandboxes: Map<string, MockBoatSandbox>;
  deletedIds: string[];
  createRequests: { idempotencyKey: string; visibility?: string }[];
  close(): Promise<void>;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function startMockBoatServer(): Promise<MockBoatServer> {
  const sandboxes = new Map<string, MockBoatSandbox>();
  const deletedIds: string[] = [];
  const createRequests: { idempotencyKey: string; visibility?: string }[] = [];
  const idempotencyKeys = new Map<string, string>();
  let nextSandbox = 1;
  let nextProcess = 1;

  const server: Server = createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const parsed = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = parsed.pathname;

    if (req.headers.authorization !== "Bearer boat_e2e_key") {
      sendJson(res, 401, { error: "unauthorized" });
      return;
    }

    if (method === "GET" && pathname === "/api/v1/sandboxes") {
      const wantedLabels = parsed.searchParams.getAll("label").map((entry) => {
        const eq = entry.indexOf("=");
        return [entry.slice(0, eq), entry.slice(eq + 1)] as const;
      });
      const matched = [...sandboxes.values()].filter((sb) =>
        wantedLabels.every(([k, v]) => sb.labels[k] === v),
      );
      sendJson(res, 200, { sandboxes: matched.map(({ files: _f, x11Commands: _x, cuaCalls: _c, ...rest }) => rest) });
      return;
    }

    if (method === "POST" && pathname === "/api/v1/sandboxes") {
      const body = JSON.parse(await readBody(req)) as { name?: string; labels?: Record<string, string>; visibility?: string };
      const idempotencyKey = String(req.headers["idempotency-key"] ?? "");
      createRequests.push({ idempotencyKey, visibility: body.visibility });
      const replayed = sandboxes.get(idempotencyKeys.get(idempotencyKey) ?? "");
      if (replayed) {
        sendJson(res, 202, { sandbox: { id: replayed.id, name: replayed.name, state: replayed.state, labels: replayed.labels } });
        return;
      }
      const id = `bx_e2e_${nextSandbox++}`;
      if (idempotencyKey) idempotencyKeys.set(idempotencyKey, id);
      const sb: MockBoatSandbox = {
        id,
        name: body.name,
        state: "ready",
        labels: body.labels ?? {},
        files: new Map(),
        x11Commands: [],
        cuaCalls: [],
        desktopMints: 0,
        updatedAt: new Date().toISOString(),
      };
      sandboxes.set(id, sb);
      sendJson(res, 202, { status: "provisioning", sandbox: { id: sb.id, name: sb.name, state: sb.state, labels: sb.labels } });
      return;
    }

    const match = /^\/api\/v1\/sandboxes\/([^/]+)(\/.*)?$/.exec(pathname);
    if (!match) {
      sendJson(res, 404, { error: "not found" });
      return;
    }

    const id = decodeURIComponent(match[1]!);
    const tail = match[2] ?? "";
    const sb = sandboxes.get(id);
    if (!sb) {
      sendJson(res, 404, { code: "not_found", message: "Sandbox not found" });
      return;
    }

    if (method === "GET" && tail === "") {
      sendJson(res, 200, { sandbox: { id: sb.id, name: sb.name, state: sb.state, labels: sb.labels, updatedAt: sb.updatedAt } });
      return;
    }
    if (method === "POST" && tail === "/resume") {
      sb.state = "ready";
      sendJson(res, 202, { sandbox: { id: sb.id, state: sb.state } });
      return;
    }
    if (method === "POST" && tail === "/stop") {
      sb.state = "archived";
      sendJson(res, 200, { sandbox: { id: sb.id, state: sb.state } });
      return;
    }
    if (method === "DELETE" && tail === "") {
      if (req.headers["x-ascii-confirm-delete"] !== id) {
        sendJson(res, 400, { error: "missing confirm delete header" });
        return;
      }
      sandboxes.delete(id);
      deletedIds.push(id);
      sendJson(res, 200, { ok: true });
      return;
    }
    if (method === "POST" && tail === "/desktop") {
      sb.desktopMints++;
      sendJson(res, 200, { desktopUrl: `https://desktop.boat.dev/${id}/vnc?_token=tok`, mode: "vnc" });
      return;
    }
    if (method === "POST" && tail === "/files/folder") {
      sendJson(res, 200, { ok: true });
      return;
    }
    if (method === "PUT" && tail === "/files") {
      const body = JSON.parse(await readBody(req)) as { path: string; content: string };
      sb.files.set(body.path, Buffer.from(body.content, "base64"));
      sendJson(res, 200, { ok: true, path: body.path });
      return;
    }
    if (method === "GET" && tail === "/files") {
      const target = parsed.searchParams.get("path")!;
      const bytes = sb.files.get(target);
      if (!bytes) {
        sendJson(res, 400, { code: "file_not_found", message: "No such file" });
        return;
      }
      sendJson(res, 200, { content: bytes.toString("base64"), encoding: "base64", size: bytes.byteLength, path: target });
      return;
    }
    if (method === "GET" && tail === "/artifacts") {
      const target = parsed.searchParams.get("path")!;
      const bytes = sb.files.get(target);
      if (!bytes) {
        sendJson(res, 404, { error: "not found" });
        return;
      }
      res.writeHead(200, { "content-type": "image/jpeg", "content-length": String(bytes.byteLength) });
      res.end(bytes);
      return;
    }
    if (method === "DELETE" && tail === "/files") {
      const target = parsed.searchParams.get("path")!;
      if (!sb.files.has(target)) {
        sendJson(res, 400, { code: "file_not_found", message: "No such file" });
        return;
      }
      sb.files.delete(target);
      sendJson(res, 200, { ok: true });
      return;
    }
    if (method === "POST" && tail === "/commands") {
      const body = JSON.parse(await readBody(req)) as { command: string; stdin?: string; detached?: boolean };
      if (body.command.includes('"$CUA_BIN" status')) {
        sendJson(res, 200, {
          exitCode: 0,
          stdout: `BIN:${BOAT_CUA_DRIVER_BINARY}\nSOCK:${BOAT_CUA_DRIVER_SOCKET}\nCua Driver daemon is running.\n`,
          stderr: "",
          timedOut: false,
        });
        return;
      }
      if (body.command.includes('"$CUA_BIN" call')) {
        const toolMatch = /'([a-z0-9_]+)'\s*;/.exec(body.command);
        const tool = toolMatch?.[1] ?? "unknown";
        const args = body.stdin ? (JSON.parse(body.stdin) as Record<string, unknown>) : {};
        sb.cuaCalls.push({ tool, args });
        const outMatch = /--screenshot-out-file '([^']+)'/.exec(body.command);
        const wroteImage = tool === "get_desktop_state" || tool === "get_window_state";
        if (wroteImage && outMatch) sb.files.set(outMatch[1]!, SAMPLE_PNG);
        const stderr = wroteImage && outMatch ? CUA_IMAGE_WRITTEN : "";
        if (tool === "get_desktop_state") {
          sendJson(res, 200, {
            exitCode: 0,
            stdout: JSON.stringify({
              screenshot_width: 1440,
              screenshot_height: 900,
              capture_id: "cap_e2e_1",
              active_window: "Chromium - Admin Portal",
            }),
            stderr,
            timedOut: false,
          });
          return;
        }
        if (tool === "get_window_state") {
          sendJson(res, 200, {
            exitCode: 0,
            stdout: JSON.stringify({
              snapshot_id: "s000000aa",
              elements: [{ element_token: "s000000aa:4", role: "button", label: "Add Member" }],
            }),
            stderr,
            timedOut: false,
          });
          return;
        }
        sendJson(res, 200, {
          exitCode: 0,
          stdout: JSON.stringify({ ok: true, effect: "confirmed", route: "accessibility" }),
          stderr: "",
          timedOut: false,
        });
        return;
      }
      if (body.command.includes("DISPLAY=")) {
        sb.x11Commands.push(body.command);
        const fileMatch = /f='(\/tmp\/teve-screen-[^']+\.jpg)'/.exec(body.command);
        if (fileMatch) {
          sb.files.set(fileMatch[1]!, SAMPLE_JPEG);
          sendJson(res, 200, {
            exitCode: 0,
            stdout: "GEOM:1440 900\nWIN:Chromium - Admin Portal\n",
            stderr: "",
            timedOut: false,
          });
          return;
        }
        if (body.command.includes("getdisplaygeometry")) {
          sendJson(res, 200, { exitCode: 0, stdout: "1440 900\n", stderr: "", timedOut: false });
          return;
        }
        sendJson(res, 200, { exitCode: 0, stdout: "", stderr: "", timedOut: false });
        return;
      }
      if (body.command.startsWith("rm -f ")) {
        const rmMatch = /rm -f '([^']+)'/.exec(body.command);
        if (rmMatch) sb.files.delete(rmMatch[1]!);
        sendJson(res, 200, { exitCode: 0, stdout: "", stderr: "", timedOut: false });
        return;
      }

      if (body.detached) {
        const processId = nextProcess++;
        const out = await new Promise<{ exitCode: number; stdout: string; stderr: string }>((resolve) => {
          const child = spawnChild("bash", ["-c", body.command.replace(/cd '\/home\/user\/workspace' && /, "")], {
            env: { ...process.env, HOME: tmpdir() },
          });
          let stdout = "";
          let stderr = "";
          child.stdout.on("data", (d) => (stdout += String(d)));
          child.stderr.on("data", (d) => (stderr += String(d)));
          child.on("close", (code) => resolve({ exitCode: code ?? 0, stdout, stderr }));
        });
        sb.files.set(`/__proc_${processId}`, Buffer.from(JSON.stringify(out)));
        sendJson(res, 200, { processId, pid: 1000 + processId });
        return;
      }
      sendJson(res, 200, { exitCode: 0, stdout: "", stderr: "", timedOut: false });
      return;
    }

    const streamMatch = /^\/commands\/(\d+)\/stream$/.exec(tail);
    if (method === "GET" && streamMatch) {
      const pid = streamMatch[1]!;
      const raw = sb.files.get(`/__proc_${pid}`);
      const out = raw
        ? (JSON.parse(raw.toString("utf8")) as { exitCode: number; stdout: string; stderr: string })
        : { exitCode: 0, stdout: "", stderr: "" };
      const lines = [
        JSON.stringify({ type: "attached", processId: Number(pid), stdoutOffset: 0, stderrOffset: 0 }),
        ...(out.stdout ? [JSON.stringify({ type: "stdout", data: out.stdout, nextOffset: out.stdout.length })] : []),
        ...(out.stderr ? [JSON.stringify({ type: "stderr", data: out.stderr, nextOffset: out.stderr.length })] : []),
        JSON.stringify({ type: "exit", status: "exited", exitCode: out.exitCode }),
      ];
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      res.end(`${lines.join("\n")}\n`);
      return;
    }

    sendJson(res, 404, { error: `unhandled ${method} ${pathname}` });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  return {
    baseUrl: `http://127.0.0.1:${port}/api/v1`,
    sandboxes,
    deletedIds,
    createRequests,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

describe("BoatSandbox end-to-end Temporal session integration", () => {
  const repoRoot = path.resolve(import.meta.dirname, "..");
  const mock = createMockProvider({ "anthropic/claude-sonnet-5": { provider: "anthropic.messages" } });
  let boatServer: MockBoatServer;
  let projectRoot: string;
  let artifactDir: string;
  let artifactStore: ReturnType<typeof localToolArtifactStore>;
  let env: TestWorkflowEnvironment;
  let worker: Worker;
  let running: Promise<void>;

  beforeAll(async () => {
    Runtime.install({ logger: new DefaultLogger("ERROR") });
    boatServer = await startMockBoatServer();

    projectRoot = mkdtempSync(path.join(repoRoot, "test", ".tmp-boat-"));
    artifactDir = mkdtempSync(path.join(tmpdir(), "teve-boat-e2e-artifacts-"));
    artifactStore = localToolArtifactStore(artifactDir);

    const agentDir = path.join(projectRoot, "agents", "desktop-agent", "agent");
    mkdirSync(path.join(agentDir, "tools"), { recursive: true });
    mkdirSync(path.join(agentDir, "instructions"), { recursive: true });
    writeFileSync(
      path.join(agentDir, "agent.ts"),
      'import { defineAgent } from "@nautilusengineering/teve";\nexport default defineAgent({ model: "anthropic/claude-sonnet-5" });\n',
    );
    writeFileSync(path.join(agentDir, "instructions.md"), "You operate web dashboards on a persistent desktop.\n");
    writeFileSync(
      path.join(agentDir, "instructions", "boat.ts"),
      `import { defineInstructions } from "@nautilusengineering/teve/instructions";
import { BOAT_CUA_INSTRUCTIONS } from "@nautilusengineering/teve/sandbox/boat";
export default defineInstructions({ content: BOAT_CUA_INSTRUCTIONS });
`,
    );
    writeFileSync(
      path.join(agentDir, "sandbox.ts"),
      `import { defineSandbox } from "@nautilusengineering/teve/sandbox";
import { BoatSandbox } from "@nautilusengineering/teve/sandbox/boat";

export const environment = BoatSandbox.environment({
  apiKey: "boat_e2e_key",
  baseUrl: ${JSON.stringify(boatServer.baseUrl)},
  idleTimeoutMs: false,
  pollMs: 5,
});

export default defineSandbox(() =>
  environment.open({
    machineKey: "agent-desktop-1",
    matchLabels: { agent: "agent-desktop-1", source: "my-app" },
  }),
);
`,
    );
    writeFileSync(
      path.join(agentDir, "tools", "computer_screenshot.ts"),
      'export { computerScreenshot as default } from "@nautilusengineering/teve/sandbox/boat";\n',
    );
    writeFileSync(
      path.join(agentDir, "tools", "computer_open_url.ts"),
      'export { computerOpenUrl as default } from "@nautilusengineering/teve/sandbox/boat";\n',
    );
    writeFileSync(
      path.join(agentDir, "tools", "computer_click.ts"),
      'export { computerClick as default } from "@nautilusengineering/teve/sandbox/boat";\n',
    );
    writeFileSync(
      path.join(agentDir, "tools", "cua_get_window_state.ts"),
      'export { cuaGetWindowState as default } from "@nautilusengineering/teve/sandbox/boat";\n',
    );
    writeFileSync(
      path.join(agentDir, "tools", "cua_click.ts"),
      'export { cuaClick as default } from "@nautilusengineering/teve/sandbox/boat";\n',
    );
    writeFileSync(
      path.join(agentDir, "tools", "desktop_url.ts"),
      `import { defineTool } from "@nautilusengineering/teve";
import { isBoatSandboxSession } from "@nautilusengineering/teve/sandbox/boat";
import { z } from "zod";

export default defineTool({
  description: "Read the sandbox ID and check desktop URL minting.",
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    const sandbox = await ctx.getSandbox();
    if (!isBoatSandboxSession(sandbox)) throw new Error("Not a Boat sandbox");
    const desktop = await sandbox.getDesktopUrl();
    return { sandboxId: sandbox.sandboxId, mode: desktop.mode, persistent: sandbox.persistent };
  },
});
`,
    );

    const registry = new AgentRegistry(projectRoot);
    registry.log = () => undefined;
    expect(await registry.load()).toEqual([]);
    expect(registry.get("desktop-agent").tools.has("cua_click")).toBe(true);
    expect(registry.get("desktop-agent").manifest.instructions).toContain(BOAT_CUA_INSTRUCTIONS.trim());

    const cli = temporalCliPath();
    env = await TestWorkflowEnvironment.createLocal(
      cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined,
    );
    worker = await createTeveWorker({
      root: projectRoot,
      registry,
      connection: env.nativeConnection,
      provider: mock.provider,
      toolArtifacts: { project: "boat-e2e", store: artifactStore },
    });
    running = worker.run();
  });

  afterAll(async () => {
    worker.shutdown();
    await running;
    await env.teardown();
    artifactStore.close();
    await boatServer.close();
    rmSync(projectRoot, { recursive: true, force: true });
    rmSync(artifactDir, { recursive: true, force: true });
  });

  type ToolOutcome = Extract<SessionOutput, { type: "tool.result" | "tool.error" }>;
  const callTool = async (session: string, tool: string, input: unknown): Promise<ToolOutcome> => {
    const outcomes: ToolOutcome[] = [];
    for await (const output of sendMessage(env.client, {
      agent: "desktop-agent",
      session,
      text: `call ${tool} ${JSON.stringify(input)}`,
    })) {
      if (output.type === "turn.error") throw new Error(output.message);
      if (output.type === "tool.result" || output.type === "tool.error") outcomes.push(output);
    }
    expect(outcomes).toHaveLength(1);
    return outcomes[0]!;
  };

  test("binds an agent to one persistent Boat machine across sessions and runs computer use + files + screenshots", async () => {
    expect(await callTool("thread-1", "computer_open_url", { url: "https://admin.example.com/members" })).toMatchObject({
      type: "tool.result",
      output: { ok: true, url: "https://admin.example.com/members" },
    });
    expect(await callTool("thread-1", "computer_click", { x: 420, y: 260 })).toMatchObject({
      type: "tool.result",
      output: { ok: true, x: 420, y: 260 },
    });
    const shot = await callTool("thread-1", "computer_screenshot", {});
    expect(shot.type).toBe("tool.result");
    const shotOutput = (shot as Extract<ToolOutcome, { type: "tool.result" }>).output as {
      type: string;
      result: { sandboxId: string; width: number; height: number; activeWindow: string };
      attachments: { mediaType: string; filename: string }[];
    };
    expect(shotOutput.type).toBe("tool-artifact-result");
    expect(shotOutput.result).toMatchObject({
      sandboxId: "bx_e2e_1",
      width: 1440,
      height: 900,
      activeWindow: "Chromium - Admin Portal",
    });
    expect(shotOutput.attachments).toMatchObject([{ mediaType: "image/png", filename: "desktop.png" }]);
    expect(JSON.stringify(shotOutput)).not.toContain(SAMPLE_PNG.toString("base64"));

    const winSnap = await callTool("thread-1", "cua_get_window_state", { pid: 844, window_id: 10725 });
    expect(winSnap.type).toBe("tool.result");
    const winSnapOutput = (winSnap as Extract<ToolOutcome, { type: "tool.result" }>).output as {
      type: string;
      result: { sandboxId: string; tool: string; session: string; data: { snapshot_id: string } };
      attachments: { mediaType: string; filename: string }[];
    };
    expect(winSnapOutput.type).toBe("tool-artifact-result");
    expect(winSnapOutput.result.data.snapshot_id).toBe("s000000aa");
    expect(winSnapOutput.attachments).toMatchObject([{ mediaType: "image/png", filename: "get_window_state.png" }]);

    expect(
      await callTool("thread-1", "cua_click", {
        target: { kind: "window", pid: 844, window_id: 10725 },
        element_token: "s000000aa:4",
      }),
    ).toMatchObject({ type: "tool.result" });

    const sonnetModel = mock.models["anthropic/claude-sonnet-5"]!;
    const hydratedToolMessage = sonnetModel.doStreamCalls
      .flatMap((c) => c.prompt)
      .filter((m) => m.role === "tool")
      .flatMap((m) => m.content)
      .find(
        (part) =>
          part.type === "tool-result" &&
          part.toolName === "cua_get_window_state" &&
          part.output.type === "content" &&
          part.output.value.some((v) => v.type === "file" && v.mediaType === "image/png"),
      );
    expect(hydratedToolMessage).toBeDefined();

    expect(await callTool("thread-1", "write_file", { filePath: "pos-session.txt", content: "signed-in\n" })).toMatchObject({
      type: "tool.result",
      output: "Wrote /home/user/workspace/pos-session.txt.",
    });
    expect(await callTool("thread-1", "desktop_url", {})).toMatchObject({
      type: "tool.result",
      output: { sandboxId: "bx_e2e_1", mode: "vnc", persistent: true },
    });

    const recorded = await getSandboxState(env.client, { agent: "desktop-agent", session: "thread-1" });
    expect(recorded?.providerName).toBe("boat");
    expect(recorded?.state as BoatSandboxSessionState).toMatchObject({
      sandboxId: "bx_e2e_1",
      mode: "machine",
      persistent: true,
      machineKey: "agent-desktop-1",
    });

    await endSession(env.client, { agent: "desktop-agent", session: "thread-1" });
    expect(boatServer.deletedIds).toEqual([]);
    expect(boatServer.sandboxes.has("bx_e2e_1")).toBe(true);

    boatServer.sandboxes.get("bx_e2e_1")!.state = "archived";
    const readInThread2 = await callTool("thread-2", "read_file", { filePath: "pos-session.txt" });
    expect(readInThread2).toMatchObject({
      type: "tool.result",
      output: { content: "1: signed-in", totalLines: 1, truncated: false },
    });
    expect(boatServer.sandboxes.size).toBe(1);
    expect(boatServer.sandboxes.get("bx_e2e_1")!.state).toBe("ready");
    const cuaCalls = boatServer.sandboxes.get("bx_e2e_1")!.cuaCalls;
    expect(cuaCalls.map((c) => c.tool)).toEqual(["click", "get_desktop_state", "get_window_state", "click"]);
    const sessions = new Set(cuaCalls.map((c) => c.args.session));
    expect(sessions.size).toBe(1);
    expect([...sessions][0]).toMatch(/^teve-[0-9a-f]{12}$/);

    await endSession(env.client, { agent: "desktop-agent", session: "thread-2" });
    expect(boatServer.deletedIds).toEqual([]);

    expect(boatServer.createRequests).toEqual([
      {
        idempotencyKey: boatIdempotencyKey({ agent: "agent-desktop-1", source: "my-app" }),
        visibility: "private",
      },
    ]);
  });
});
