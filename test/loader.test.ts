import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { callableInProgram } from "../src/execution/code-mode/catalog.js";
import { AgentRegistry } from "../src/loader.js";
import { findProject } from "../src/project.js";
import type { SandboxDefinition } from "../src/sandbox/runtime.js";
import { copyFixture } from "./helpers.js";

const roots: string[] = [];
const fixture = () => {
  const root = copyFixture();
  roots.push(root);
  return root;
};

afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

describe("agent folders", () => {
  test("each folder under agents/ becomes an agent with its files as tools and skills", async () => {
    const registry = new AgentRegistry(fixture());

    expect(await registry.load()).toEqual([]);
    expect(registry.names()).toEqual(["echo", "waiter", "weather"]);

    const weather = registry.get("weather").manifest;
    expect(weather).toMatchObject({ name: "weather", model: "mock", maxSteps: 20, sessionTimeout: "30 days" });
    expect(weather.tools.map((tool) => tool.name)).toEqual(["get_time", "get_weather", "load_skill"]);
    expect(weather.instructions).toContain("You are a weather assistant.");
    expect(weather.instructions).toContain("- packing: What to pack for a trip.");
    expect(weather.instructions).toContain("- umbrella: Take an umbrella when it rains.");

    expect(registry.get("echo").manifest).toMatchObject({ maxSteps: 3, tools: [] });
    expect(registry.get("echo").manifest.instructions).toBe("Repeat what the user says.");
  });

  test("a file that exports eve's sleep, no_reply or ask_question adds a tool that the workflow runs", async () => {
    const registry = new AgentRegistry(fixture());
    await registry.load();

    expect(registry.get("waiter").manifest.tools).toMatchObject([
      { name: "ask_question", workflow: "ask_question", inputSchema: { required: ["question"] } },
      { name: "echo_value" },
      { name: "no_reply", workflow: "no_reply", inputSchema: { type: "object" } },
      {
        name: "sleep",
        workflow: "sleep",
        description: expect.stringContaining("Wait for a specified amount of time"),
        inputSchema: { required: ["seconds"] },
      },
    ]);
    expect(registry.get("weather").manifest.tools.every((tool) => tool.workflow === undefined)).toBe(true);
  });

  test("a tool's schema reaches the model as JSON Schema, whatever it was written in", async () => {
    const registry = new AgentRegistry(fixture());
    await registry.load();
    const tools = Object.fromEntries(registry.get("weather").manifest.tools.map((tool) => [tool.name, tool]));

    expect(tools.get_weather).toMatchObject({
      description: "Get the weather for a city.",
      timeout: "5 minutes",
      retries: 0,
      inputSchema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
    });
    expect(tools.get_weather?.inputSchema).not.toHaveProperty("$schema");
    expect(tools.get_time?.inputSchema).toEqual({
      type: "object",
      properties: { zone: { type: "string" } },
      required: ["zone"],
    });
    expect(tools.load_skill?.inputSchema).toMatchObject({
      properties: { name: { enum: ["packing", "umbrella"] } },
    });
  });

  test("a dynamic tool map may name tools inputSchema and outputSchema", async () => {
    const root = fixture();
    const tools = path.join(root, "agents/weather/agent/tools");
    writeFileSync(path.join(tools, "by-key.ts"), `
      import { defineDynamic } from "@nautilusengineering/teve";
      import { defineTool } from "@nautilusengineering/teve/tools";
      export default defineDynamic(() => ({
        inputSchema: defineTool({ description: "First named tool", inputSchema: {}, execute: () => 1 }),
        outputSchema: defineTool({ description: "Second named tool", inputSchema: {}, execute: () => 2 }),
      }));
    `);
    writeFileSync(path.join(tools, "by-file.ts"), `
      import { defineDynamic } from "@nautilusengineering/teve";
      import { defineTool } from "@nautilusengineering/teve/tools";
      export default defineDynamic(() => defineTool({
        description: "One client tool",
        inputSchema: {},
        outputSchema: { type: "string" },
      }));
    `);
    const registry = new AgentRegistry(root);
    expect(await registry.load()).toEqual([]);
    const resolved = await registry.resolve("weather", {
      sessionId: "teve:weather:dynamic-tool-map",
      turn: { id: "turn_0", auth: null, now: 0 },
      messages: async () => [],
      abortSignal: new AbortController().signal,
    });
    expect(resolved.manifest.tools).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "inputSchema", description: "First named tool" }),
      expect.objectContaining({ name: "outputSchema", description: "Second named tool" }),
      expect.objectContaining({ name: "by-file", clientOutputSchema: { type: "string" } }),
    ]));
  });

  test("a single agent/ folder is named after its package", () => {
    const root = fixture();
    rmSync(path.join(root, "agents"), { recursive: true });
    mkdirSync(path.join(root, "agent"));
    writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "@acme/support" }));

    expect(findProject(root).agents).toEqual([{ name: "support", dir: path.join(root, "agent") }]);
  });

  test("a directory with no agents says what to create", () => {
    const root = fixture();
    rmSync(path.join(root, "agents"), { recursive: true });

    expect(() => findProject(root)).toThrow("Create agent/agent.ts and agent/instructions.md");
  });
});

describe("reloading", () => {
  test("an agent that fails to load keeps its last good version", async () => {
    const root = fixture();
    const toolFile = path.join(root, "agents", "weather", "agent", "tools", "get_weather.ts");
    const original = readFileSync(toolFile, "utf8");
    const registry = new AgentRegistry(root);
    await registry.load();

    writeFileSync(toolFile, "export default {");
    const errors = await registry.load();

    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("weather:");
    expect(registry.get("weather").tools.has("get_weather")).toBe(true);

    writeFileSync(toolFile, original.replace("Get the weather for a city.", "Get tomorrow's weather."));
    expect(await registry.load()).toEqual([]);
    expect(registry.get("weather").tools.get("get_weather")?.definition.description).toBe("Get tomorrow's weather.");
  });

  test("the sandbox file's own source names its template, as in eve, and a file that it imports does not", async () => {
    const root = copyFixture("sandbox");
    roots.push(root);
    const sandboxFile = path.join(root, "agents", "idler", "agent", "sandbox.ts");
    const registry = new AgentRegistry(root);
    const revision = () =>
      (registry.get("idler").sandbox as unknown as { input: { definition: SandboxDefinition } }).input.definition.revision;
    const hashOf = (file: string) =>
      createHash("sha256").update("sandbox-source\0").update(readFileSync(file)).digest("hex");

    expect(await registry.load()).toEqual([]);
    const first = revision();
    expect(first).toBe(hashOf(sandboxFile));

    appendFileSync(path.join(root, "lib", "recording-sandbox.ts"), "\n// A change to a helper.\n");
    expect(await registry.load()).toEqual([]);
    expect(revision()).toBe(first);

    appendFileSync(sandboxFile, "\n// A change to the sandbox file.\n");
    expect(await registry.load()).toEqual([]);
    expect(revision()).not.toBe(first);
    expect(revision()).toBe(hashOf(sandboxFile));
  });

  test("a missing instructions.md is reported by path", async () => {
    const root = fixture();
    rmSync(path.join(root, "agents", "weather", "agent", "instructions.md"));

    expect(await new AgentRegistry(root).load()).toEqual(["weather: agents/weather/agent/instructions.md is missing."]);
  });

  test("compaction is on unless the agent turns it off, and its settings are checked", async () => {
    const root = fixture();
    const agentFile = path.join(root, "agents", "echo", "agent.ts");
    const agent = (compaction: string) =>
      writeFileSync(agentFile, `import { defineAgent } from "@nautilusengineering/teve";\nexport default defineAgent({ model: "mock", compaction: ${compaction} });`);
    const registry = new AgentRegistry(root);

    expect(await registry.load()).toEqual([]);
    expect(registry.get("echo").manifest.compaction).toEqual({ threshold: 0.9 });

    agent('{ threshold: 0.75, model: "small", contextWindow: 200_000 }');
    expect(await registry.load()).toEqual([]);
    expect(registry.get("echo").manifest.compaction).toEqual({ threshold: 0.75, model: "small", contextWindow: 200_000 });

    agent("false");
    expect(await registry.load()).toEqual([]);
    expect(registry.get("echo").manifest.compaction).toBeUndefined();

    agent("{ threshold: 90 }");
    expect(await registry.load()).toEqual([
      "echo: agents/echo/agent.ts: `compaction.threshold` must be a number above 0 and at most 1.",
    ]);
    agent("{ threshold: 0.5, backgroundThreshold: 0.3 }");
    expect(await registry.load()).toEqual([]);
    expect(registry.get("echo").manifest.compaction).toEqual({ threshold: 0.5, backgroundThreshold: 0.3 });
    agent("{ threshold: 0.5, backgroundThreshold: 0.5 }");
    expect(await registry.load()).toEqual([
      "echo: agents/echo/agent.ts: `compaction.backgroundThreshold` must be a number above 0 and below `compaction.threshold`.",
    ]);
    agent("{ contextWindow: 0 }");
    expect(await registry.load()).toEqual([
      "echo: agents/echo/agent.ts: `compaction.contextWindow` must be a number of tokens.",
    ]);
  });

  test("`modelOptions.promptCache` is checked as in eve", async () => {
    const root = fixture();
    const agentFile = path.join(root, "agents", "echo", "agent.ts");
    const agent = (modelOptions: string) =>
      writeFileSync(
        agentFile,
        `import { defineAgent } from "@nautilusengineering/teve";\nexport default defineAgent({ model: "mock", modelOptions: ${modelOptions} } as never);`
      );
    const registry = new AgentRegistry(root);

    expect(await registry.load()).toEqual([]);
    expect(registry.get("echo").promptCache).toBeUndefined();

    agent('{ promptCache: { anthropic: { ttl: "1h" } } }');
    expect(await registry.load()).toEqual([]);
    expect(registry.get("echo").promptCache).toEqual({ anthropic: { ttl: "1h" } });
    expect(registry.get("echo").manifest.modelProfile).toBeUndefined();

    agent("{ promptCache: { anthropic: {} } }");
    expect(await registry.load()).toEqual([]);
    expect(registry.get("echo").promptCache).toEqual({ anthropic: {} });

    agent('{ promptCache: { anthropic: { ttl: "2h" } } }');
    expect(await registry.load()).toEqual([
      'echo: agents/echo/agent.ts: "modelOptions.promptCache.anthropic.ttl" must be "5m" or "1h"; received "2h".',
    ]);
    agent("{ promptCache: { openai: {} } }");
    expect(await registry.load()).toEqual(['echo: agents/echo/agent.ts: In "modelOptions.promptCache": Unknown key "openai".']);
    agent('{ experimentalCacheAwareWaits: "true" }');
    expect(await registry.load()).toEqual([
      'echo: agents/echo/agent.ts: "modelOptions.experimentalCacheAwareWaits" must be a boolean.',
    ]);
    agent('{ promptCache: "1h" }');
    expect(await registry.load()).toEqual(['echo: agents/echo/agent.ts: "modelOptions.promptCache" must be an object.']);
  });

  test("`modelOptions.promptCacheKeepWarm` is checked, and its times follow the cache's lifetime", async () => {
    const root = fixture();
    const agentFile = path.join(root, "agents", "echo", "agent.ts");
    const agent = (modelOptions: string) =>
      writeFileSync(
        agentFile,
        `import { defineAgent } from "@nautilusengineering/teve";\nexport default defineAgent({ model: "mock", modelOptions: ${modelOptions} } as never);`
      );
    const registry = new AgentRegistry(root);
    const minutes = (count: number) => count * 60_000;

    expect(await registry.load()).toEqual([]);
    expect(registry.get("echo").keepWarm).toBeUndefined();
    agent("{ promptCacheKeepWarm: false }");
    expect(await registry.load()).toEqual([]);
    expect(registry.get("echo").keepWarm).toBeUndefined();

    agent("{ promptCacheKeepWarm: true }");
    expect(await registry.load()).toEqual([]);
    expect(registry.get("echo").keepWarm).toEqual({ intervalMs: minutes(4), maxIdleMs: minutes(60), ttlMs: minutes(5) });
    agent('{ promptCache: { anthropic: { ttl: "1h" } }, promptCacheKeepWarm: {} }');
    expect(await registry.load()).toEqual([]);
    expect(registry.get("echo").keepWarm).toEqual({ intervalMs: minutes(50), maxIdleMs: minutes(24 * 60), ttlMs: minutes(60) });
    expect(registry.get("echo").manifest).not.toHaveProperty("cacheKeepWarm");

    agent('{ promptCache: { anthropic: { ttl: "1h" } }, promptCacheKeepWarm: { interval: "45 minutes", maxIdle: "8 hours" } }');
    expect(await registry.load()).toEqual([]);
    expect(registry.get("echo").keepWarm).toEqual({ intervalMs: minutes(45), maxIdleMs: minutes(8 * 60), ttlMs: minutes(60) });

    agent('{ promptCacheKeepWarm: { interval: "5 minutes" } }');
    expect(await registry.load()).toEqual([
      'echo: agents/echo/agent.ts: "modelOptions.promptCacheKeepWarm".interval must be shorter than the cache lives, which is 5 minutes with ttl "5m"; received "5 minutes".',
    ]);
    agent('{ promptCache: { anthropic: { ttl: "1h" } }, promptCacheKeepWarm: { interval: "2 hours" } }');
    expect(await registry.load()).toEqual([
      'echo: agents/echo/agent.ts: "modelOptions.promptCacheKeepWarm".interval must be shorter than the cache lives, which is 1 hour with ttl "1h"; received "2 hours".',
    ]);
    agent('{ promptCacheKeepWarm: { maxIdle: "soon" } }');
    expect(await registry.load()).toEqual([
      'echo: agents/echo/agent.ts: "modelOptions.promptCacheKeepWarm".maxIdle must be a duration above zero, such as "50 minutes"; received "soon".',
    ]);
    agent("{ promptCacheKeepWarm: { interval: 0 } }");
    expect(await registry.load()).toEqual([
      'echo: agents/echo/agent.ts: "modelOptions.promptCacheKeepWarm".interval must be a duration above zero, such as "50 minutes"; received 0.',
    ]);
    agent("{ promptCacheKeepWarm: { every: 5 } }");
    expect(await registry.load()).toEqual(['echo: agents/echo/agent.ts: In "modelOptions.promptCacheKeepWarm": Unknown key "every".']);
    agent('{ promptCacheKeepWarm: "1h" }');
    expect(await registry.load()).toEqual([
      'echo: agents/echo/agent.ts: "modelOptions.promptCacheKeepWarm" must be true, false, or an object.',
    ]);
  });

  test("`modelOptions.providerOptions` and `structuredOutput` are checked, and the manifest has them", async () => {
    const root = fixture();
    const agentFile = path.join(root, "agents", "echo", "agent.ts");
    const agent = (settings: string) =>
      writeFileSync(agentFile, `import { defineAgent } from "@nautilusengineering/teve";\nexport default defineAgent({ model: "mock", ${settings} } as never);`);
    const registry = new AgentRegistry(root);

    expect(await registry.load()).toEqual([]);
    expect(registry.get("echo").manifest).not.toHaveProperty("providerOptions");
    expect(registry.get("echo").manifest).not.toHaveProperty("structuredOutput");

    agent('structuredOutput: "provider", modelOptions: { providerOptions: { anthropic: { effort: "low" } } }');
    expect(await registry.load()).toEqual([]);
    expect(registry.get("echo").manifest).toMatchObject({
      structuredOutput: "provider",
      providerOptions: { anthropic: { effort: "low" } },
    });

    agent('structuredOutput: "reply-tool"');
    expect(await registry.load()).toEqual([]);
    expect(registry.get("echo").manifest).not.toHaveProperty("structuredOutput");

    agent('structuredOutput: "native"');
    expect(await registry.load()).toEqual([
      'echo: agents/echo/agent.ts: `structuredOutput` must be "reply-tool" or "provider"; received "native".',
    ]);
    const shape =
      'echo: agents/echo/agent.ts: "modelOptions.providerOptions" must be an object that has a JSON object for each provider\'s name.';
    agent('modelOptions: { providerOptions: { anthropic: "low" } }');
    expect(await registry.load()).toEqual([shape]);
    agent("modelOptions: { providerOptions: [] }");
    expect(await registry.load()).toEqual([shape]);
    agent("modelOptions: { effort: 'low' }");
    expect(await registry.load()).toEqual(['echo: agents/echo/agent.ts: In "modelOptions": Unknown key "effort".']);
  });

  test("instructions and skills can be modules, and what teve does not support is reported by path", async () => {
    const root = fixture();
    const dir = path.join(root, "agents", "echo");
    const instructions = (definition: string) =>
      writeFileSync(
        path.join(dir, "instructions.ts"),
        `import { defineInstructions } from "@nautilusengineering/teve/instructions";\nexport default defineInstructions(${definition});`
      );
    const registry = new AgentRegistry(root);

    instructions('{ content: "From a module." }');
    expect(await registry.load()).toEqual(["echo: agents/echo has instructions.md and instructions.ts. Keep one of them."]);
    rmSync(path.join(dir, "instructions.md"));
    expect(await registry.load()).toEqual([]);
    expect(registry.get("echo").manifest.instructions).toBe("From a module.");
    expect(registry.get("echo").resolve).toBeUndefined();

    instructions('{ content: "For the conversation.", role: "user" }');
    expect(await registry.load()).toEqual([]);
    expect(registry.get("echo").manifest.instructions).toBe("");
    expect(registry.get("echo").manifest.userInstructions).toEqual([
      { key: "agents/echo/instructions.ts", content: "For the conversation." },
    ]);

    instructions('{ content: "Invalid role.", role: "assistant" as never }');
    expect(await registry.load()).toEqual([
      'echo: agents/echo/instructions.ts sets `role: "assistant"`. Instructions role must be "system" or "user".',
    ]);

    instructions('{ content: "No cache on user.", role: "user", cache: false }');
    expect(await registry.load()).toEqual([
      'echo: agents/echo/instructions.ts: "cache" only applies to system instructions.',
    ]);

    instructions('{ content: "Uncached system.", cache: false }');
    expect(await registry.load()).toEqual([]);
    expect(registry.get("echo").manifest.systemBlocks).toEqual(["", "Uncached system."]);
    expect(registry.get("echo").manifest.instructions).toBe("Uncached system.");
    instructions('{ content: "From a module." }');

    mkdirSync(path.join(dir, "skills"));
    const skill = (definition: string) =>
      writeFileSync(path.join(dir, "skills", "notes.ts"), `import { defineSkill } from "@nautilusengineering/teve/skills";\nexport default defineSkill(${definition});`);
    skill('{ description: "Use for notes.", content: "Write notes." }');
    expect(await registry.load()).toEqual([]);
    expect(registry.get("echo").skills).toEqual([{ name: "notes", description: "Use for notes.", content: "Write notes." }]);
    expect(registry.get("echo").manifest.tools.map((tool) => tool.name)).toEqual(["load_skill"]);

    skill('{ description: "Use for notes.", content: "Write notes.", files: { "a.md": "A" } } as never');
    expect(await registry.load()).toEqual([
      "echo: agents/echo/skills/notes.ts sets `files`, which teve does not support. A skill with files is a skills/<name>/ directory.",
    ]);
    writeFileSync(path.join(dir, "skills", "notes.ts"), "export default { description: 5 };");
    expect(await registry.load()).toEqual([
      "echo: agents/echo/skills/notes.ts must give defineSkill({ description, content }).",
    ]);
  });

  test("a tool file that does not export a tool is reported by path", async () => {
    const root = fixture();
    writeFileSync(
      path.join(root, "agents", "weather", "agent", "tools", "get_time.ts"),
      'export default { description: "No execute." };'
    );

    expect(await new AgentRegistry(root).load()).toEqual([
      "weather: agents/weather/agent/tools/get_time.ts must default-export defineTool({ description, inputSchema, execute }).",
    ]);
  });
});

describe("optional default tools", () => {
  async function optionalTools(setting: boolean | undefined, sandbox: boolean, files: Record<string, string> = {}, claude = false) {
    const root = fixture();
    const dir = path.join(root, "agents/echo");
    writeFileSync(path.join(dir, "agent.ts"), `export default ${JSON.stringify({
      model: "mock", defaultTools: setting, ...(claude && { harness: "claude-code" }),
    })};`);
    if (sandbox) mkdirSync(path.join(dir, "sandbox"));
    mkdirSync(path.join(dir, "tools"));
    for (const [name, source] of Object.entries(files)) writeFileSync(path.join(dir, "tools", name + ".ts"), source);

    const registry = new AgentRegistry(root);
    expect(await registry.load()).toEqual([]);
    return registry.get("echo");
  }

  test.each([
    [undefined, false, []],
    [undefined, true, ["bash", "edit_file", "read_file", "write_file"]],
    [false, false, []],
    [false, true, []],
    [true, false, ["web_search", "bash", "edit_file", "read_file", "web_fetch", "write_file"]],
    [true, true, ["web_search", "bash", "edit_file", "read_file", "web_fetch", "write_file"]],
  ] as const)("defaultTools %s with a sandbox directory set to %s", async (value, sandbox, expected) => {
    const agent = await optionalTools(value, sandbox);
    expect(agent.manifest.tools.map(({ name }) => name)).toEqual(expected);
    expect(agent.manifest.sandbox).toBe(sandbox || value === true ? true : undefined);
    const readFile = agent.manifest.tools.find(({ name }) => name === "read_file");
    if ((expected as readonly string[]).includes("read_file")) {
      expect(readFile).toMatchObject({
        outputMode: "views-v1",
        readOnly: true,
        description: expect.stringContaining("when tool artifact storage is enabled"),
      });
    }
  });

  test("a wrapped import uses a default sandbox and the same projection on the Claude Code harness", async () => {
    const agent = await optionalTools(false, false, {
      bash: `import { defineTool } from "@nautilusengineering/teve";
        import { bash } from "@nautilusengineering/teve/tools/bash";
        export default defineTool({ ...bash, description: "Run a wrapped command." });`,
      read_file: `export { default } from "@nautilusengineering/teve/tools/read_file";`,
      write_file: `export { default } from "@nautilusengineering/teve/tools/write_file";`,
      edit_file: `export { default } from "@nautilusengineering/teve/tools/edit_file";`,
    }, true);
    expect(agent.sandbox?.providerName).toBe("default");
    expect(agent.manifest.tools.map(({ name }) => name)).toEqual(["bash", "edit_file", "read_file", "write_file"]);
    expect(agent.manifest.tools[0]).toMatchObject({ description: "Run a wrapped command.", outputMode: "views-v1" });
    expect(agent.tools.get("bash")?.builtin).toBe(true);
  });

  test("explicit files can replace or disable optional defaults", async () => {
    const agent = await optionalTools(true, false, {
      bash: `export default { description: "Replacement.", inputSchema: {}, execute: () => "replacement" };`,
      read_file: `import { disableTool } from "@nautilusengineering/teve"; export default disableTool();`,
      web_fetch: `import { disableTool } from "@nautilusengineering/teve"; export default disableTool();`,
      web_search: `import { disableTool } from "@nautilusengineering/teve"; export default disableTool();`,
    });
    expect(agent.manifest.tools.map(({ name }) => name)).toEqual(["bash", "edit_file", "write_file"]);
    expect(agent.manifest.tools[0]).toMatchObject({ description: "Replacement." });
    expect(agent.tools.get("bash")?.builtin).toBe(false);
  });
  test("Claude Code omits automatic search and keeps an authored function named web_search", async () => {
    const defaults = await optionalTools(true, false, {}, true);
    expect(defaults.manifest.tools.map(({ name }) => name)).toEqual([
      "bash", "edit_file", "read_file", "web_fetch", "write_file",
    ]);
    const authored = await optionalTools(true, false, {
      web_search: `export default { description: "Local search.", inputSchema: {}, execute: () => "local" };`,
    }, true);
    expect(authored.manifest.tools.find(({ name }) => name === "web_search")).toMatchObject({
      description: "Local search.",
    });
  });

});

test.each([
  ['dynamicDefinitions: "step", modelOptions: { promptCacheKeepWarm: true }', /cannot keep the prompt cache warm/],
  ['prepareStep() {}, modelOptions: { promptCacheKeepWarm: true }', /"prepareStep" cannot keep the prompt cache warm/],
  ['dynamicDefinitions: "step", harness: "claude-code"', /step cadence requires the native harness/],
  ['stopWhen() { return false; }, harness: "claude-code"', /step callbacks require the native harness/],
])("the loader rejects incompatible step settings: %s", async (options, error) => {
  const root = fixture();
  writeFileSync(path.join(root, "agents", "echo", "agent.ts"), `export default { model: "mock", ${options} };`);
  expect(await new AgentRegistry(root).load()).toEqual([expect.stringMatching(error)]);
});

test.each([
  ["a string", 'execute: () => "asked", endsTurn: "yes"', "", /"endsTurn" must be a boolean or a function/],
  ["a client tool", "outputSchema: {}, endsTurn: true", "", /"endsTurn" requires a tool that executes on the native harness/],
  ["Claude Code", 'execute: () => "asked", endsTurn: true', ', harness: "claude-code"', /"endsTurn" requires a tool that executes on the native harness/],
])("the loader rejects endsTurn on %s", async (_case, fields, harness, error) => {
  const root = fixture();
  writeFileSync(path.join(root, "agents/echo/agent.ts"), `export default { model: "mock"${harness} };`);
  mkdirSync(path.join(root, "agents/echo/tools"));
  writeFileSync(path.join(root, "agents/echo/tools/ask.ts"), `export default { description: "Ask.", inputSchema: {}, ${fields} };`);
  expect(await new AgentRegistry(root).load()).toEqual([expect.stringMatching(error)]);
});

test("endsTurn marks static and dynamic tools without making the agent dynamic or the tool callable in programs", async () => {
  const root = fixture();
  const tools = path.join(root, "agents/weather/agent/tools");
  const source = '({ description: "Ask.", inputSchema: {}, execute: () => "asked", endsTurn: true })';
  writeFileSync(path.join(tools, "ask.ts"), `export default ${source};`);
  writeFileSync(path.join(tools, "maybe.ts"), `export default ${source.replace("true", "() => true")};`);
  writeFileSync(path.join(tools, "ask_later.ts"),
    `import { defineDynamic } from "@nautilusengineering/teve"; export default defineDynamic(() => ${source});`);
  const registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  const fixed = registry.get("weather");
  expect(fixed.dynamic).toBeUndefined();
  const ask = fixed.manifest.tools.find(({ name }) => name === "ask")!;
  const getTime = fixed.manifest.tools.find(({ name }) => name === "get_time")!;
  const maybe = fixed.manifest.tools.find(({ name }) => name === "maybe")!;
  expect(maybe).toMatchObject({ endsTurn: "conditional", description: "Ask." });
  expect(callableInProgram(maybe)).toBe(false);
  expect(ask.endsTurn).toBe(true);
  expect(ask.description).toMatch(/^Ask\.\n\nCalling this tool ends your turn once it succeeds/);
  expect(getTime).not.toHaveProperty("endsTurn");
  expect([callableInProgram(ask), callableInProgram(getTime)]).toEqual([false, true]);
  const resolved = await registry.resolve("weather", {
    sessionId: "session", turn: { id: "turn", auth: null, now: 0 },
    messages: async () => [], abortSignal: new AbortController().signal,
  });
  expect(resolved.manifest.tools.find(({ name }) => name === "ask_later")?.endsTurn).toBe(true);
});

test("a subagent that copies the agent ignores endsTurn", async () => {
  const root = fixture();
  const tools = path.join(root, "agents/echo/tools");
  mkdirSync(tools, { recursive: true });
  writeFileSync(path.join(tools, "agent.ts"), 'export { default } from "@nautilusengineering/teve/tools/agent";');
  writeFileSync(path.join(tools, "ask.ts"), 'export default { description: "Ask.", inputSchema: {}, execute: () => "asked", endsTurn: true };');
  const registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  const copy = registry.get(registry.get("echo").manifest.tasks!.targets[0]!.agent);
  const ask = copy.manifest.tools.find(({ name }) => name === "ask");
  expect(ask?.description).toBe("Ask.");
  expect(ask).not.toHaveProperty("endsTurn");
});

test("a hook on a dynamic agent requires an explicit cadence", async () => {
  const root = fixture();
  writeFileSync(path.join(root, "agents", "echo", "agent.ts"), `
    import { defineDynamic } from "@nautilusengineering/teve";
    export default { model: defineDynamic(() => "mock"), prepareStep() {} };
  `);
  expect(await new AgentRegistry(root).load()).toEqual([expect.stringContaining('require explicit "dynamicDefinitions"')]);
});

test("agent and static and dynamic tool approvals survive loading as flags only", async () => {
  const root = fixture();
  writeFileSync(path.join(root, "agents/weather/agent/agent.ts"), 'export default { model: "mock", approval: () => true };');
  const source = '({ description: "Test", inputSchema: {}, execute: () => "done", approval: { request: () => true } })';
  writeFileSync(path.join(root, "agents/weather/agent/tools/static_gate.ts"), `export default ${source};`);
  writeFileSync(path.join(root, "agents/weather/agent/tools/dynamic_gate.ts"),
    `import { defineDynamic } from "@nautilusengineering/teve"; export default defineDynamic(() => ${source});`);
  const registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([]);
  const fixed = registry.get("weather");
  expect(fixed.approval).toBeTypeOf("function");
  expect(fixed.manifest.approval).toBe(true);
  expect(fixed.manifest.tools.find(({ name }) => name === "static_gate")?.approval).toBe(true);
  expect(fixed.manifest.tools.find(({ name }) => name === "get_time")?.approval).toBeUndefined();
  const resolved = await registry.resolve("weather", {
    sessionId: "session", turn: { id: "turn", auth: null, now: 0 },
    messages: async () => [], abortSignal: new AbortController().signal,
  });
  expect(resolved.manifest.tools.find(({ name }) => name === "dynamic_gate")?.approval).toBe(true);
  expect(registry.get("echo").manifest.approval).toBeUndefined();
});

test.each(['{ request: true }', '{ request: () => true, response: "any" }', 'null'])(
  "the loader rejects an invalid tool approval %s", async (approval) => {
    const root = fixture();
    writeFileSync(path.join(root, "agents/weather/agent/tools/gate.ts"),
      `export default { description: "Test", inputSchema: {}, execute: () => "done", approval: ${approval} };`);
    const registry = new AgentRegistry(root);
    expect(await registry.load()).toEqual([expect.stringContaining('gate.ts: "approval" must be')]);
  }
);

test.each([
  ["", "requires outputSchema"],
  ['outputSchema: { type: "string", pattern: ".*" },', "pattern is an unsupported schema keyword"],
  ['outputSchema: { type: "number", minimum: "0" },', "minimum has an invalid value"],
  ['outputSchema: [],', "outputSchema must be a JSON Schema object."],
  ['outputSchema: { type: "null" }, execute: false,', "execute must be a function"],
])("rejects an invalid client tool declaration %s", async (fields, message) => {
  const root = fixture();
  writeFileSync(path.join(root, "agents/weather/agent/tools/client.ts"),
    `export default { description: "Client", inputSchema: {}, ${fields} };`);
  const registry = new AgentRegistry(root);
  expect(await registry.load()).toEqual([expect.stringContaining(message)]);
});

test("the loader refuses client-only tools on Claude Code", async () => {
  const root = fixture();
  writeFileSync(path.join(root, "agents/weather/agent/agent.ts"),
    'export default { model: "claude-opus-5-5", harness: "claude-code" };');
  writeFileSync(path.join(root, "agents/weather/agent/tools/client.ts"),
    'export default { description: "Client", inputSchema: {}, outputSchema: { type: "null" } };');
  expect(await new AgentRegistry(root).load()).toEqual([expect.stringContaining("client tools require the native harness")]);
});

describe("managed subagent definitions", () => {
  const addSpecialist = (root: string, config: string, name = "reviewer") => {
    const dir = path.join(root, "agents", "echo", "subagents", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "agent.ts"), `export default { model: "mock", ${config} };`);
    return dir;
  };

  test("root copies are opt-in and omit root-only tools", async () => {
    const root = fixture();
    const dir = path.join(root, "agents", "echo", "tools");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "agent.ts"), 'export { default } from "@nautilusengineering/teve/tools/agent";');
    writeFileSync(path.join(dir, "internal.ts"), 'export default { description: "Root only", inputSchema: {}, execute() {}, availableInSubagents: false };');
    addSpecialist(root, 'description: "Reviews changes"');
    const registry = new AgentRegistry(root);

    expect(await registry.load()).toEqual([]);
    const catalog = registry.get("echo").manifest.tasks;
    expect(catalog?.targets.map(({ name }) => name)).toEqual(["agent", "reviewer"]);
    const copy = registry.get(catalog!.targets[0]!.agent);
    expect(copy.manifest.tasks).toBeUndefined();
    expect(copy.tools.has("agent")).toBe(false);
    expect(copy.tools.has("internal")).toBe(false);
    expect(registry.names()).toContain("echo");
    expect(registry.names()).not.toContain(copy.manifest.name);
    expect(registry.get("weather").manifest.tasks).toBeUndefined();
  });

  test("authored tools retain the agent slot and hidden specialists can share their name", async () => {
    const root = fixture();
    const dir = path.join(root, "agents", "echo", "tools");
    mkdirSync(dir, { recursive: true });
    for (const name of ["agent", "reviewer"]) {
      writeFileSync(path.join(dir, `${name}.ts`), 'export default { description: "Authored", inputSchema: {}, execute() {} };');
    }
    const reviewer = addSpecialist(root, 'description: "Reviews changes", tool: false');
    const registry = new AgentRegistry(root);

    expect(await registry.load()).toEqual([]);
    expect(registry.get("echo").manifest.tasks?.targets).toMatchObject([{ name: "reviewer", exposed: false }]);
    expect(registry.get("echo").tools.get("agent")?.definition.description).toBe("Authored");
    writeFileSync(path.join(reviewer, "agent.ts"), 'export default { model: "mock", description: "Reviews changes" };');
    expect(await registry.load()).toEqual([expect.stringContaining("already has this name")]);
  });

  test("disabled specialists stay out of the catalog and Claude Code definitions fail", async () => {
    const root = fixture();
    const dir = path.join(root, "agents", "echo", "tools");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "reviewer.ts"), 'import { disableTool } from "@nautilusengineering/teve"; export default disableTool();');
    const reviewer = addSpecialist(root, 'description: "Reviews changes"');
    const registry = new AgentRegistry(root);
    expect(await registry.load()).toEqual([]);
    expect(registry.get("echo").manifest.tasks).toBeUndefined();

    rmSync(path.join(dir, "reviewer.ts"));
    writeFileSync(path.join(reviewer, "agent.ts"), 'export default { model: "mock", description: "Reviews changes", harness: "claude-code" };');
    expect(await registry.load()).toEqual([expect.stringContaining("require the native harness")]);
  });
});

describe("approval timeout configuration", () => {
  test("parses positive durations and null on agent.ts and tool approval config, and rejects invalid values", async () => {
    const root = fixture();
    const dir = path.join(root, "agents", "echo");
    const toolsDir = path.join(dir, "tools");
    mkdirSync(toolsDir, { recursive: true });
    writeFileSync(
      path.join(toolsDir, "deploy.ts"),
      `import { defineTool } from "@nautilusengineering/teve";
export default defineTool({
  description: "Deploy.",
  inputSchema: {},
  approval: { request: () => true, timeout: null },
  execute: () => "ok",
});`
    );

    writeFileSync(path.join(dir, "agent.ts"), 'export default { model: "mock", approvalTimeout: "48 hours" };');
    const registry = new AgentRegistry(root);
    expect(await registry.load()).toEqual([]);
    expect(registry.get("echo").manifest.approvalTimeoutMs).toBe(48 * 60 * 60 * 1000);

    writeFileSync(path.join(dir, "agent.ts"), 'export default { model: "mock", approvalTimeout: null };');
    expect(await registry.load()).toEqual([]);
    expect(registry.get("echo").manifest.approvalTimeoutMs).toBeNull();

    writeFileSync(path.join(dir, "agent.ts"), 'export default { model: "mock", approvalTimeout: 0 };');
    expect(await registry.load()).toEqual([expect.stringContaining('"approvalTimeout" must be a positive duration')]);

    writeFileSync(path.join(dir, "agent.ts"), 'export default { model: "mock", approvalTimeout: "bogus" };');
    expect(await registry.load()).toEqual([expect.stringContaining('"approvalTimeout" must be a positive duration')]);

    writeFileSync(path.join(dir, "agent.ts"), 'export default { model: "mock" };');
    writeFileSync(
      path.join(toolsDir, "deploy.ts"),
      `import { defineTool } from "@nautilusengineering/teve";
export default defineTool({
  description: "Deploy.",
  inputSchema: {},
  approval: { request: () => true, timeout: "-5 seconds" },
  execute: () => "ok",
});`
    );
    expect(await registry.load()).toEqual([expect.stringContaining('"approval.timeout" must be a positive duration')]);
  });
});

describe("deferred authored tools", () => {
  test("moves deferred authored tools into the catalog index and rejects invalid combinations", async () => {
    const root = fixture();
    const dir = path.join(root, "agents", "echo");
    const toolsDir = path.join(dir, "tools");
    mkdirSync(toolsDir, { recursive: true });
    writeFileSync(
      path.join(toolsDir, "ops__restart.ts"),
      `import { defineTool } from "@nautilusengineering/teve";
export default defineTool({
  description: "Restart a service.",
  deferred: true,
  inputSchema: { type: "object", properties: { service: { type: "string" } } },
  execute: ({ service }) => ({ restarted: service }),
});`
    );
    writeFileSync(
      path.join(toolsDir, "archive_order.ts"),
      `import { defineTool } from "@nautilusengineering/teve";
export default defineTool({
  description: "Archive an order.",
  deferred: true,
  availableInSubagents: false,
  inputSchema: { type: "object" },
  execute: () => ({ archived: true }),
});`
    );
    writeFileSync(
      path.join(toolsDir, "ping.ts"),
      `import { defineTool } from "@nautilusengineering/teve";
export default defineTool({
  description: "Ping immediately.",
  inputSchema: { type: "object" },
  execute: () => "pong",
});`
    );
    writeFileSync(path.join(toolsDir, "agent.ts"), 'export { default } from "@nautilusengineering/teve/tools/agent";');

    const registry = new AgentRegistry(root);
    expect(await registry.load()).toEqual([]);
    const loaded = registry.get("echo");
    expect(loaded.manifest.tools.map((tool) => tool.name)).toContain("ping");
    expect(loaded.manifest.tools.map((tool) => tool.name)).toContain("teve__search");
    expect(loaded.manifest.tools.map((tool) => tool.name)).toContain("teve__tool");
    expect(loaded.manifest.tools.map((tool) => tool.name)).not.toContain("ops__restart");
    expect(loaded.manifest.tools.map((tool) => tool.name)).not.toContain("archive_order");
    expect([...loaded.deferred.keys()].sort()).toEqual(["archive_order", "ops__restart"]);
    expect(loaded.manifest.instructions).toContain("## More tools");
    expect(loaded.manifest.instructions).toContain("- ops__");

    const copyName = loaded.manifest.tasks!.targets[0]!.agent;
    const copy = registry.get(copyName);
    expect([...copy.deferred.keys()]).toEqual(["ops__restart"]);

    writeFileSync(
      path.join(toolsDir, "approved_tool.ts"),
      `import { defineTool } from "@nautilusengineering/teve";
export default defineTool({
  description: "Ask before calling.",
  deferred: true,
  approval: () => true,
  inputSchema: {},
  execute: () => "no",
});`
    );
    expect(await registry.load()).toEqual([]);
    rmSync(path.join(toolsDir, "approved_tool.ts"));

    const originalAgent = readFileSync(path.join(root, "agents/echo/agent.ts"), "utf8");
    writeFileSync(
      path.join(root, "agents/echo/agent.ts"),
      'export default { model: "mock", approval: () => true };'
    );
    writeFileSync(
      path.join(toolsDir, "agent_approved_deferred.ts"),
      `import { defineTool } from "@nautilusengineering/teve";
export default defineTool({
  description: "Available under agent approval.",
  deferred: true,
  inputSchema: {},
  execute: () => "no",
});`
    );
    expect(await registry.load()).toEqual([]);
    rmSync(path.join(toolsDir, "agent_approved_deferred.ts"));
    writeFileSync(path.join(root, "agents/echo/agent.ts"), originalAgent);

    writeFileSync(
      path.join(toolsDir, "bad_client.ts"),
      `export default {
  description: "Client tool.",
  deferred: true,
  inputSchema: {},
  outputSchema: {},
};`
    );
    expect(await registry.load()).toEqual([expect.stringContaining('client tools cannot set "deferred"')]);
    rmSync(path.join(toolsDir, "bad_client.ts"));

    writeFileSync(
      path.join(toolsDir, "bad_workflow.ts"),
      `import sleep from "@nautilusengineering/teve/tools/sleep";
export default { ...sleep, deferred: true };`
    );
    expect(await registry.load()).toEqual([expect.stringContaining('only authored workflow tools')]);
    rmSync(path.join(toolsDir, "bad_workflow.ts"));
  });
});
