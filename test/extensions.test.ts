import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MockActivityEnvironment } from "@temporalio/testing";
import { afterEach, expect, test } from "vitest";
import { z } from "zod";
import { createActivities } from "../src/activities.js";
import { readProjectInstructions } from "../src/extensions.js";
import { defineExtension } from "../src/index.js";
import { AgentRegistry, type LoadedAgent } from "../src/loader.js";
import project from "../src/vendor/eve/extensions/code/extension/instructions/project.js";
import { copyFixture } from "./helpers.js";

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

function fixture() {
  const root = copyFixture();
  roots.push(root);
  const put = (file: string, content: string) => {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  };
  const agent = (file: string, content: string) => put("agents/echo/" + file, content);
  const extension = (file: string, content: string) => put("shared/" + file, content);
  const registry = new AgentRegistry(root);
  const resolve = () => registry.resolve("echo", {
    sessionId: "teve:echo:test", turn: { id: "turn_0", now: 0, auth: null },
    messages: async () => [], abortSignal: new AbortController().signal,
  });
  return { root, put, agent, extension, registry, resolve };
}

const run = (agent: LoadedAgent, name: string, input = {}) => agent.tools.get(name)!.definition.execute!(input, {} as never);
const api = JSON.stringify(path.resolve(import.meta.dirname, "../src/vendor/eve/public/extension/index.ts"));
const configured = `
  import { defineExtension } from ${api};
  import { z } from "zod";
  export default defineExtension({ config: z.object({ label: z.string(), count: z.number().default(2) }) });
`;
const tool = (value: string) => `export default { description: "Label", inputSchema: {}, execute: () => ${value} };`;

test("config is typed and validated synchronously", () => {
  const extension = defineExtension({ config: z.object({ count: z.number().default(4) }) });
  expect(extension.config.count).toBe(4);
  extension({ count: 7 });
  const value: number = extension.config.count;
  expect(value).toBe(7);
  const required = defineExtension({ config: z.object({ pin: z.string().min(10, "too short") }) });
  expect(() => required({ pin: "secret" })).toThrow(/Invalid extension config:.*pin/);
  const asyncSchema = defineExtension({ config: z.string().refine(async () => true) });
  expect(() => asyncSchema("secret")).toThrow(/synchronously/);
});

test("the same extension binds config before evaluating files and isolates mounts across reloads", async () => {
  const { agent, extension, registry, resolve } = fixture();
  extension("extension.ts", configured);
  extension("instructions.md", "Use the shared tools.");
  extension("tools/read.ts", `import ext from "../extension.js"; const label = ext.config.label; ${tool("label + ext.config.count")}`);
  extension("skills/help/SKILL.md", "---\ndescription: Read a label\n---\nCheck the label.");
  extension("skills/help/data.txt", "asset");
  extension("connections/docs.ts", 'export default { url: "https://example.com/mcp", description: "Docs" };');
  extension("schedules/daily.md", "---\ncron: 0 9 * * *\n---\nRead it");
  extension("hooks/trace.ts", 'export default { events: { "turn.started"() {} } };');
  extension("subagents/helper/agent.ts", 'export default { model: "mock", description: "Read" };');
  extension("subagents/helper/tools/label.ts", `import ext from "../../../extension"; ${tool("ext.config.label")}`);
  const mount = (name: string, label: string) =>
    agent(`extensions/${name}.ts`, `import ext from "../../../shared/extension"; export default ext({ label: "${label}" });`);
  mount("east", "one");
  mount("west", "two");
  expect(await registry.load()).toEqual([]);
  const loaded = await resolve();
  expect(run(loaded, "east__read")).toBe("one2");
  expect(run(loaded, "west__read")).toBe("two2");
  expect(run(loaded, "load_skill", { name: "east__help" })).toBe("Check the label.");
  expect(loaded.manifest.instructions).toContain("Repeat what the user says.\n\nUse the shared tools.");
  expect(loaded.manifest.instructions).toContain("west__help: Read a label");
  expect(loaded.connections.map((c) => c.connectionName)).toEqual(["east__docs", "west__docs"]);
  expect([...loaded.fixedSchedules.keys()]).toEqual(["east__daily", "west__daily"]);
  expect(loaded.manifest.hooks?.slugs).toEqual(["east__trace", "west__trace"]);
  expect(run(registry.get("echo/subagents/east__helper"), "label")).toBe("one");
  expect(run(registry.get("echo/subagents/west__helper"), "label")).toBe("two");
  expect(JSON.stringify(loaded.manifest)).not.toContain('"label":"one"');
  const source = loaded.tools.get("east__read")!.source!;
  expect(source).toBe("agents/echo/extensions/east/tools/read.ts");
  expect(loaded.toolSourceDigest!(source)).toBeTruthy();
  mount("east", "three");
  expect(await registry.load()).toEqual([]);
  const next = await resolve();
  expect(run(next, "east__read")).toBe("three2");
  expect(run(loaded, "east__read")).toBe("one2");
  expect(next.toolBundleDigest!(source)).not.toEqual(loaded.toolBundleDigest!(source));
  expect(next.approvalRevision()).not.toEqual(loaded.approvalRevision());
});

test("directory overrides and root overrides replace files, while instruction fragments and hooks accumulate", async () => {
  const { agent, extension, registry, resolve } = fixture();
  extension("extension.ts", `import { defineExtension } from ${api}; export default defineExtension();`);
  extension("tools/a.ts", tool('"package"'));
  extension("tools/b.ts", "throw new Error('replaced modules must not run');");
  extension("tools/c.ts", tool('"disabled"'));
  extension("skills/read.md", "original");
  extension("instructions.md", "Package instructions");
  extension("hooks/log.ts", 'export default { events: { "turn.started"() {} } };');
  agent("extensions/team/extension.ts", 'export { default } from "../../../../shared/extension";');
  agent("extensions/team/tools/a.ts", tool('"mount"'));
  agent("extensions/team/tools/b.ts", tool('"mount"'));
  agent("extensions/team/tools/c.ts", 'import { disableTool } from "@nautilusengineering/teve"; export default disableTool();');
  agent("extensions/team/skills/read.ts", 'export default { description: "Help", content: "replacement" };');
  agent("extensions/team/instructions/note.md", "Mount instructions");
  agent("extensions/team/hooks/log.ts", 'export default { events: { "turn.settled"() {} } };');
  agent("tools/team__a.ts", tool('"root"'));
  expect(await registry.load()).toEqual([]);
  const loaded = await resolve();
  expect(run(loaded, "team__a")).toBe("root");
  expect(run(loaded, "team__b")).toBe("mount");
  expect(loaded.tools.has("team__c")).toBe(false);
  expect(run(loaded, "load_skill", { name: "team__read" })).toBe("replacement");
  expect(loaded.manifest.instructions).toContain("Package instructions");
  expect(loaded.manifest.instructions).toContain("Mount instructions");
  expect(loaded.manifest.instructions.indexOf("Package instructions")).toBeLessThan(
    loaded.manifest.instructions.indexOf("Mount instructions")
  );
  expect(loaded.hooks.map(({ slug }) => slug)).toEqual(["overrides/team__log", "team__log"]);
});

test("namespaces dynamic maps, channels, approvals, deferred tools and explicit schedule ids", async () => {
  const { agent, extension, registry, resolve } = fixture();
  extension("extension.ts", configured);
  agent("extensions/work.ts", 'import ext from "../../../shared/extension"; export default ext({ label: "hi" });');
  agent("tools/work__blocked.ts", 'import { disableTool } from "@nautilusengineering/teve"; export default disableTool();');
  extension("tools/list.ts", `
    import { defineDynamic } from "@nautilusengineering/teve";
    import ext from "../extension";
    const read = { description: "Read", inputSchema: {}, execute: () => ext.config.label };
    export default defineDynamic(() => ({ read: { ...read, approval: () => "denied" }, blocked: read, lazy: { ...read, deferred: true } }));
  `);
  extension("skills/map.ts", `
    export default { [Symbol.for("eve.dynamic")]: () => ({ dynamic: { description: "test", content: "guide" }, static: { description: "test", content: "remote" } }) };
  `);
  agent("connections/work__static.ts", 'export default { description: "Local API", url: "https://example.org" };');
  agent("skills/work__static.md", "Local guide");
  extension("connections/map.ts", `
    import { defineDynamic } from "@nautilusengineering/teve";
    export default defineDynamic(() => ({ dynamic: { description: "API", url: "https://example.com" }, static: { description: "remote", url: "https://example.net" } }));
  `);
  extension("channels/inbox.ts", `
    import { defineChannel } from "@nautilusengineering/teve/channels";
    export default defineChannel({ routes: [] });
  `);
  extension("schedules/notes.ts", `
    import { defineDynamicSchedules } from "@nautilusengineering/teve/experimental/schedules";
    import { z } from "zod";
    export default defineDynamicSchedules({ id: "notes", inputSchema: z.object({}), auth: () => null, run() {} });
  `);
  expect(await registry.load()).toEqual([]);
  const loaded = await resolve();
  expect(loaded.tools.has("work__blocked")).toBe(false);
  expect(loaded.tools.has("read")).toBe(false);
  expect(loaded.manifest.tools.find((t) => t.name === "work__read")?.approval).toBe(true);
  expect(loaded.deferred.get("work__lazy")?.source).toBe("agents/echo/extensions/work/tools/list.ts");
  expect(run(loaded, "load_skill", { name: "work__dynamic" })).toBe("guide");
  expect(run(loaded, "load_skill", { name: "work__static" })).toBe("Local guide");
  expect(loaded.connections.map((c) => [c.connectionName, c.url])).toEqual([
    ["work__static", "https://example.org"], ["work__dynamic", "https://example.com"],
  ]);
  expect(loaded.channels.has("work__inbox")).toBe(true);
  expect(loaded.schedules.has("work__notes")).toBe(true);
  expect(loaded.tools.has("schedule__work__notes__create")).toBe(true);
});

test("rejects invalid mounts without replacing a working agent", async () => {
  const { agent, extension, registry } = fixture();
  extension("extension.ts", configured);
  const mount = (value: string) => agent("extensions/shared.ts", `import ext from "../../../shared/extension"; export default ${value};`);
  mount('ext({ label: "first" })');
  expect(await registry.load()).toEqual([]);
  const first = registry.get("echo");
  mount('ext({ label: "private-value", count: "invalid" })');
  expect(await registry.load()).toEqual([expect.stringMatching(/Invalid extension config.*count/)]);
  expect(registry.get("echo")).toBe(first);
  mount("ext");
  expect((await registry.load()).join()).toContain("call the extension");
  mount('ext({ label: "ok" })');
  agent("connections/shared.ts", 'export default { url: "https://example.com", description: "Docs" };');
  expect((await registry.load()).join()).toContain("already owns");
  extension("sandbox.ts", "export default null;");
  expect((await registry.load()).join()).toContain("cannot define sandbox");
  agent("extensions/shared/extension.ts", "export default null;");
  expect((await registry.load()).join()).toContain("Duplicate extension mount");
});

test("loads the declared distribution directory of an installed package and ignores declarations", async () => {
  const { root, put, agent, registry } = fixture();
  const pkg = "node_modules/@test/labels/";
  put(pkg + "package.json", JSON.stringify({
    name: "@test/labels", exports: "./dist/index.mjs", eve: { extension: { dist: "./dist/extension" } },
  }));
  put(pkg + "dist/index.mjs", "throw new Error('use the distribution directory');");
  put(pkg + "dist/extension/extension.mjs", configured);
  put(pkg + "dist/extension/tools/read.d.mts", "declare const value: string;");
  put(pkg + "dist/extension/tools/read.mjs", `import ext from "../extension.mjs"; ${tool("ext.config.label")}`);
  agent("extensions/labels.ts", 'import labels from "@test/labels"; export default labels({ label: "working" });');
  expect(await registry.load()).toEqual([]);
  expect(run(registry.get("echo"), "labels__read")).toBe("working");
  rmSync(path.join(root, "agents/echo/extensions/labels.ts"));
  agent("extensions/labels/extension.ts", 'import labels from "@test/labels"; export default labels({ label: "override-ok" });');
  agent("extensions/labels/tools/extra.ts", `import labels from "@test/labels"; ${tool("labels.config.label")}`);
  expect(await registry.load()).toEqual([]);
  expect(run(registry.get("echo"), "labels__extra")).toBe("override-ok");
  put(pkg + "package.json", JSON.stringify({
    name: "@test/labels", exports: "./dist/index.mjs", eve: { extension: { dist: "../../outside" } },
  }));
  expect((await registry.load()).join()).toContain("must stay inside the package");
});

test("surfaces safe config errors without leaking values", async () => {
  const { root, put, agent, extension, registry } = fixture();
  extension("extension.ts", `
    import { defineExtension } from ${api};
    import { z } from "zod";
    export default defineExtension({ config: z.string().refine(async () => true) });
  `);
  agent("extensions/async.ts", 'import ext from "../../../shared/extension"; export default ext("secret");');
  const asyncErrors = (await registry.load()).join();
  expect(asyncErrors).toContain("synchronously");
  expect(asyncErrors).not.toContain("secret");
  rmSync(path.join(root, "agents/echo/extensions/async.ts"));
  put("eve-like/extension.js", `export default () => { throw new Error("Invalid extension config: github.token: secret-value"); };`);
  agent("extensions/pkg.ts", 'import ext from "../../../eve-like/extension"; export default ext({});');
  const errors = (await registry.load()).join();
  expect(errors).toContain("Invalid extension config. Check github.token.");
  expect(errors).not.toContain("secret-value");
  rmSync(path.join(root, "agents/echo/extensions/pkg.ts"));
  put("node_modules/eve/package.json", JSON.stringify({
    name: "eve", type: "module", exports: { "./extensions/code": "./code/extension.js" },
  }));
  put("node_modules/eve/code/extension.js", 'export default () => ({ [Symbol.for("eve.mounted-extension")]: true });');
  put("node_modules/eve/code/instructions/project.js", 'export default { [Symbol.for("eve.dynamic")]: () => null };');
  agent("agent.ts", 'import { defineAgent } from "@nautilusengineering/teve"; export default defineAgent({ model: "mock", defaultTools: true });');
  agent("extensions/code.ts", 'import code from "eve/extensions/code"; export default code({});');
  expect(await registry.load()).toEqual([]);
  expect(registry.get("echo").manifest.hooks).toMatchObject({
    slugs: [], sandbox: true, project: "agents/echo/extensions/code/instructions/project.js", events: [],
  });
});

test("an agent inside the repository mounts a built-in extension in a plain Node process", () => {
  const { root, agent } = fixture();
  agent("agent.ts", 'import { defineAgent } from "@nautilusengineering/teve"; export default defineAgent({ model: "mock", defaultTools: true });');
  agent("extensions/code.ts", 'import code from "@nautilusengineering/teve/extensions/code"; export default code({});');
  const cli = path.resolve(import.meta.dirname, "../bin/teve.js");
  expect(execFileSync(process.execPath, [cli, "info"], { cwd: root, encoding: "utf8" })).toContain("code__investigate");
});

test("readProjectInstructions runs eve's reader and tells a missing file from a failed read", async () => {
  const commands: string[] = [];
  const read = (run: () => Promise<{ exitCode: number; stdout: string; stderr: string }>) =>
    readProjectInstructions(project, {
      session: { id: "teve:echo:test", agent: "echo", name: "test", auth: { current: null } },
      channel: null,
      turn: { id: "t1" },
      now: new Date(0),
      model: { id: "mock" },
      getSandbox: async () => ({
        resolvePath: (name: string) => `/workspace/${name}`,
        run: async ({ command }: { command: string }) => {
          commands.push(command);
          return await run();
        },
      } as never),
    }, new AbortController().signal);
  expect(await read(async () => ({ exitCode: 0, stdout: "/workspace/AGENTS.md\nUse pnpm.\n", stderr: "" }))).toBe(
    'Project-specific instructions and guidelines:\n\n<project_instructions path="/workspace/AGENTS.md">\nUse pnpm.\n\n</project_instructions>',
  );
  expect(commands[0]).toContain('head -c 64001 < "$f"');
  expect(await read(async () => ({ exitCode: 0, stdout: "", stderr: "" }))).toBe("");
  expect(await read(async () => ({ exitCode: 1, stdout: "", stderr: "boom" }))).toBeUndefined();
  expect(await read(async () => { throw new Error("cancelled"); })).toBeUndefined();
});

test("opening hook records running state when sandbox open fails and preserves session on project-read abort", async () => {
  const { agent, extension, registry } = fixture();
  extension("extension.ts", `import { defineExtension } from ${api}; export default defineExtension();`);
  agent("extensions/code/extension.ts", 'export { default } from "../../../../shared/extension";');
  agent("extensions/code/hooks/open.ts", 'export default { events: { async "turn.started"(_e, ctx) { await ctx.getSandbox(); } } };');
  agent("agent.ts", 'import { defineAgent } from "@nautilusengineering/teve"; export default defineAgent({ model: "mock", defaultTools: true });');
  expect(await registry.load()).toEqual([]);
  const loaded = registry.get("echo");
  const env = new MockActivityEnvironment();
  const baseInput = {
    agent: "echo",
    cursor: { offset: 0, line: 0, turns: 0, events: ["turn.started"] as const },
    auth: { current: null, initiator: null },
    kind: "opening" as const,
    turnId: "t1",
    sequence: 0,
    now: 1,
    model: "mock",
    deliveries: [{ id: "d1", text: "hi", auth: null }],
    afterOffset: 0,
  };
  let closeCount = 0;
  const fakeRegistry = {
    get: () => ({
      ...loaded,
      manifest: { ...loaded.manifest, hooks: { ...loaded.manifest.hooks!, project: "proj" } },
      sandbox: {
        open: async () => { throw new Error("open failed after start"); },
        idleTimeoutMs: () => 5_000,
      },
    }),
  } as unknown as typeof registry;
  const failed = await env.run(createActivities(fakeRegistry).runHookLines, {
    ...baseInput,
    sandbox: { id: "s1", session: null, project: "proj" },
  });
  expect(failed).toMatchObject({
    error: { message: expect.stringContaining("open failed after start") },
    sandbox: { running: { idleTimeoutMs: 5_000 } },
  });

  const abortEnv = new MockActivityEnvironment();
  const session = { generation: "g1", providerName: "mock", state: {}, stateProtocolVersion: 1 };
  const abortingRegistry = {
    get: () => ({
      ...loaded,
      projectInstructions: project,
      manifest: { ...loaded.manifest, hooks: { ...loaded.manifest.hooks!, project: "proj" } },
      sandbox: {
        open: async () => ({
          sandbox: {
            resolvePath: (name: string) => `/workspace/${name}`,
            run: async () => {
              abortEnv.cancel();
              throw new Error("aborted");
            },
          },
          record: () => session,
          running: () => true,
          close: async () => { closeCount += 1; },
        }),
        idleTimeoutMs: () => 5_000,
      },
    }),
  } as unknown as typeof registry;
  const aborted = await abortEnv.run(createActivities(abortingRegistry).runHookLines, {
    ...baseInput,
    sandbox: { id: "s2", session: null, project: "proj" },
  });
  expect(aborted).toMatchObject({ sandbox: { session, running: { idleTimeoutMs: 5_000 } } });
  expect(aborted).not.toHaveProperty("project");
  expect(closeCount).toBe(1);
});
