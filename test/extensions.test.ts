import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { z } from "zod";
import { defineExtension } from "../src/index.js";
import { AgentRegistry, type LoadedAgent } from "../src/loader.js";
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
const api = JSON.stringify(path.resolve(import.meta.dirname, "../src/extension.ts"));
const configured = `
  import { defineExtension } from ${api};
  import { z } from "zod";
  export default defineExtension({ config: z.object({ label: z.string(), count: z.number().default(2) }) });
`;
const tool = (value: string) => `export default { description: "Label", inputSchema: {}, execute: () => ${value} };`;

test("config is typed, validated synchronously and kept out of diagnostics", () => {
  const extension = defineExtension({ config: z.object({ count: z.number().default(4) }) });
  expect(() => extension.config).toThrow(/Configure/);
  extension({});
  const value: number = extension.config.count;
  expect(value).toBe(4);
  const invalid = defineExtension({ config: z.object({ pin: z.string().min(10, "secret") }) });
  expect(() => invalid({ pin: "secret" })).toThrow(/^Invalid extension config. Check pin\.$/);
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
  const { put, agent, registry } = fixture();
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
});
