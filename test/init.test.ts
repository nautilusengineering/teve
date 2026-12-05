import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { packageManager, scaffold } from "../src/init.js";

const roots: string[] = [];

function directory(files: Record<string, string> = {}): string {
  mkdirSync(path.join(import.meta.dirname, ".tmp-init"), { recursive: true });
  const root = mkdtempSync(path.join(import.meta.dirname, ".tmp-init", "My Agent-"));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), content);
  }
  return root;
}

const read = (root: string, name: string) => readFileSync(path.join(root, name), "utf8");

afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

describe("teve init", () => {
  test("an empty directory gets a project with a starter agent", () => {
    const root = directory();

    expect(scaffold(root, "npm").sort()).toEqual(
      [".env.example", ".gitignore", "agent/agent.ts", "agent/instructions.md", "agent/tools/get_weather.ts", "package.json"].sort()
    );
    expect(JSON.parse(read(root, "package.json"))).toMatchObject({
      name: expect.stringMatching(/^my-agent-/),
      type: "module",
      scripts: { dev: "teve dev" },
    });
    expect(read(root, "agent/agent.ts")).toContain("defineAgent(");
  });

  test("a pnpm project also gets the install scripts that pnpm may skip", () => {
    const root = directory();

    expect(scaffold(root, "pnpm")).toContain("pnpm-workspace.yaml");
    expect(read(root, "pnpm-workspace.yaml")).toContain("allowBuilds:\n");
  });

  test("a second run writes nothing", () => {
    const root = directory();
    scaffold(root, "pnpm");

    expect(scaffold(root, "pnpm")).toEqual([]);
  });

  test("an existing project keeps its files and its agent", () => {
    const root = directory({
      "package.json": '{"name":"mine"}\n',
      "pnpm-workspace.yaml": "packages:\n  - web\n",
      "agents/support/agent.ts": "export default {};\n",
    });

    expect(scaffold(root, "pnpm")).toEqual([".gitignore"]);
    expect(read(root, "package.json")).toBe('{"name":"mine"}\n');
    expect(read(root, "pnpm-workspace.yaml")).toBe("packages:\n  - web\n");
  });

  test("the lockfile picks the package manager, then the command that ran teve init, then npm", () => {
    expect(packageManager(directory({ "pnpm-lock.yaml": "" }), "npm/11.0.0 node/v24.22.1")).toBe("pnpm");
    expect(packageManager(directory({ "yarn.lock": "" }), "")).toBe("yarn");
    expect(packageManager(directory(), "pnpm/12.17.0 npm/? node/v24.22.1")).toBe("pnpm");
    expect(packageManager(directory(), "bun/1.3.0")).toBe("bun");
    expect(packageManager(directory(), "")).toBe("npm");
  });
});
