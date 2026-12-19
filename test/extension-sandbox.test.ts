import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime } from "@temporalio/worker";
import { expect, test } from "vitest";
import { clearSession, endSession, getMessages, sendMessage } from "../src/client.js";
import { temporalCliPath } from "../src/connect.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";
import { createMockProvider } from "./mock-model.js";

test("the code extension reads the session sandbox and announces project instructions once", async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  const cli = temporalCliPath();
  const env = await TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: "existing-path", path: cli } } } : undefined
  );
  const root = copyFixture("sandbox");
  const agent = path.join(root, "agents/coder/agent");
  const write = (file: string, content: string) => {
    const target = path.join(agent, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  };
  try {
    write("extensions/git.ts", 'import git from "@nautilusengineering/teve/extensions/git"; export default git({});');
    write("extensions/restricted.ts", `
      import git from "@nautilusengineering/teve/extensions/git";
      export default git({ github: {
        connector: "github/example", principalType: "app", broker: async () => {}, authorize: () => false,
      } });
    `);
    write("extensions/code/extension.ts", 'import code from "@nautilusengineering/teve/extensions/code"; export default code({});');
    write("extensions/code/hooks/prepare.ts", `
      export default { events: { async "turn.started"(_, ctx) {
        await (await ctx.getSandbox()).run({ command: "echo ready > prepared" });
      } } };
    `);
    write("extensions/code/tools/protected.ts", `
      export default {
        description: "Protected tool", inputSchema: { type: "object" },
        approval: () => ({ type: "denied", reason: "Extension policy denied." }),
        execute: () => "must not run",
      };
    `);
    write("sandbox/workspace/AGENTS.md", "Project convention A\n");
    write("sandbox/workspace/CLAUDE.md", "Fallback convention B");
    const registry = new AgentRegistry(root);
    expect(await registry.load()).toEqual([]);
    const loaded = await registry.resolve("coder", {
      sessionId: "teve:coder:example", turn: { id: "t", now: 0, auth: null },
      messages: async () => [], abortSignal: new AbortController().signal,
    });
    expect(loaded.skills.map((s) => s.name)).toEqual(expect.arrayContaining(["code__investigate", "code__review", "git__pr"]));
    expect(loaded.manifest.instructions).toContain("# Coding");
    expect(loaded.tools.has("git__gh")).toBe(false);
    expect(loaded.manifest.tools.find((tool) => tool.name === "restricted__gh")?.approval).toBe(true);
    expect(JSON.stringify(loaded.manifest)).not.toContain("github/example");
    expect(loaded.manifest.hooks?.slugs).toContain("code__authenticate");
    const worker = await createTeveWorker({ root, registry, connection: env.nativeConnection, provider: createMockProvider().provider });
    await worker.runUntil(async () => {
      const ref = { agent: "coder", session: "opening" };
      for (const command of ["cat prepared AGENTS.md", "echo later > AGENTS.md && cat AGENTS.md"]) {
        const results = [];
        for await (const output of sendMessage(env.client, { ...ref, text: "call bash " + JSON.stringify({ command }) })) {
          if (output.type === "turn.error" || output.type === "tool.error") throw new Error(output.message);
          if (output.type === "tool.result") results.push(output.output);
        }
        expect(results).toEqual([command.startsWith("cat") ? "ready\nProject convention A\n" : "later\n"]);
      }
      const denied = [];
      for await (const output of sendMessage(env.client, { ...ref, text: "call code__protected {}" })) {
        if (output.type === "tool.result" || output.type === "tool.error") denied.push(output);
      }
      expect(denied).toMatchObject([{ type: "tool.error", message: "Extension policy denied." }]);
      const badGh = [];
      for await (const output of sendMessage(env.client, { ...ref, text: 'call restricted__gh {"command":"gh pr list | cat","description":"list"}' })) {
        if (output.type === "tool.result" || output.type === "tool.error") badGh.push(output);
      }
      expect(badGh).toMatchObject([{ type: "tool.error", message: expect.stringContaining("argv syntax only") }]);
      const messages = await getMessages(env.client, ref);
      const project = messages.filter((m) => m.role === "user" && typeof m.content === "string" && m.content.includes("project_instructions"));
      expect(project).toHaveLength(1);
      expect(project[0]?.content).toContain("Project-specific instructions and guidelines:");
      expect(project[0]?.content).toContain("Project convention A");
      expect(project[0]?.content).not.toContain("Fallback convention B");
      for await (const output of sendMessage(env.client, { ...ref, text: 'call bash {"command":"rm AGENTS.md"}' })) {
        if (output.type === "turn.error" || output.type === "tool.error") throw new Error(output.message);
      }
      await clearSession(env.client, ref);
      for await (const output of sendMessage(env.client, { ...ref, text: "say checking" })) {
        if (output.type === "turn.error") throw new Error(output.message);
      }
      expect((await getMessages(env.client, ref))[0]?.content).toContain("Fallback convention B");
      await endSession(env.client, ref);
    });
  } finally {
    await env.teardown();
    rmSync(root, { recursive: true, force: true });
  }
});
