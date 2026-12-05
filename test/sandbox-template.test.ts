import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, expect, test } from "vitest";
import { AgentSandbox } from "../src/sandbox/runtime.js";
import { defineSandboxProvider, type SandboxConnection } from "../src/vendor/eve/sandbox/provider.js";

const templates = new Map<string, { builtBy: string; from?: string }>();
const builds: string[] = [];
const connection = { workspaceRoot: "/workspace" } as SandboxConnection;

const Stored = defineSandboxProvider<{ label: string; from?: string }>({
  name: "stored",
  environment(options) {
    return {
      async prepare(context) {
        const key = context.templateKey({ label: options.label, from: options.from });
        if (!templates.has(key)) {
          builds.push(options.label);
          templates.set(key, { builtBy: options.label, from: options.from });
          await context.populate(connection);
        }
        return { key };
      },
      async start() {
        throw new Error("The test starts no sandbox.");
      },
      async resume() {
        throw new Error("The test resumes no sandbox.");
      },
      async onSessionEnd() {},
    };
  },
});

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function workerSandbox(environment: ReturnType<typeof Stored.environment>, revision = "r1") {
  const root = mkdtempSync(path.join(tmpdir(), "teve-template-"));
  roots.push(root);
  return new AgentSandbox({
    root,
    agent: "coder",
    sandboxDir: path.join(root, "sandbox"),
    definition: { selector: () => environment.open(), environment, logicalPath: "agent/sandbox.ts", revision },
    resources: { workspace: [], skills: [] },
    log: () => undefined,
  });
}
const stored = async (sandbox: AgentSandbox) => templates.get(((await sandbox.prepare()) as { key: string }).key);

test("an environment given to refreshTemplate builds the agent's template of that version", async () => {
  const prepared: string[] = [];
  const own = Stored.environment({
    label: "own",
    prepare: async () => {
      prepared.push("own");
    },
  });
  const first = workerSandbox(own);
  const base = (await first.prepare()) as { key: string };
  expect(prepared).toEqual(["own"]);

  const update = Stored.environment({
    label: "update",
    from: base.key,
    prepare: async () => {
      prepared.push("update");
    },
  });
  await first.refreshTemplate("v2", { environment: update });
  expect(prepared).toEqual(["own", "update"]);
  expect(await stored(first)).toEqual({ builtBy: "update", from: base.key });

  const second = workerSandbox(own);
  await second.refreshTemplate("v2");
  expect(await stored(second)).toEqual({ builtBy: "update", from: base.key });
  expect(builds).toEqual(["own", "update"]);
  expect(prepared).toEqual(["own", "update"]);

  await second.refreshTemplate("v3");
  expect(await stored(second)).toEqual({ builtBy: "own", from: undefined });
});

test("refreshTemplate refuses an environment of another provider", async () => {
  const Other = defineSandboxProvider<{ label: string }>({
    name: "other",
    environment: () => ({
      prepare: async () => ({}),
      start: async () => {
        throw new Error("The test starts no sandbox.");
      },
      resume: async () => {
        throw new Error("The test resumes no sandbox.");
      },
      onSessionEnd: async () => {},
    }),
  });
  const sandbox = workerSandbox(Stored.environment({ label: "own" }));
  await expect(sandbox.refreshTemplate("v9", { environment: Other.environment({ label: "x" }) })).rejects.toThrow(
    /A template is for one provider/
  );
});

test("an environment given first makes the agent's own provider look for its template first", async () => {
  const sandbox = workerSandbox(Stored.environment({ label: "own" }), "r2");
  const before = builds.length;
  await sandbox.refreshTemplate("v5", { environment: Stored.environment({ label: "update" }) });
  expect(builds.slice(before)).toEqual(["own", "update"]);
});

test("a sandbox that a worker opens during its first refreshTemplate waits for it, and builds nothing beside it", async () => {
  const sandbox = workerSandbox(Stored.environment({ label: "first" }), "r3");
  let read!: (version: string) => void;
  const before = builds.length;

  const refresh = sandbox.refreshTemplate(new Promise<string>((resolve) => (read = resolve)));
  const opened = sandbox.prepare();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(builds.length).toBe(before);

  read("v1");
  await refresh;
  expect(builds.slice(before)).toEqual(["first"]);
  expect(await opened).toEqual(await sandbox.prepare());
});

test("when the first refreshTemplate fails, a sandbox that waited starts from the template with no version", async () => {
  const sandbox = workerSandbox(Stored.environment({ label: "fallback" }), "r4");
  const before = builds.length;

  const refresh = sandbox.refreshTemplate(Promise.reject(new Error("GitHub did not answer.")));
  const opened = sandbox.prepare();

  await expect(refresh).rejects.toThrow("GitHub did not answer.");
  await opened;
  expect(builds.slice(before)).toEqual(["fallback"]);
  await sandbox.refreshTemplate("v2");
  expect(builds.slice(before)).toEqual(["fallback", "fallback"]);
});
