import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { pluginPatchProblem } from "../src/plugin-patch.js";

const lib = path.dirname(createRequire(import.meta.url).resolve("@temporalio/ai-sdk"));
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function pluginCopy(change: (file: string, source: string) => string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "teve-plugin-"));
  dirs.push(dir);
  for (const file of ["activities.js", "provider.js"]) {
    writeFileSync(path.join(dir, file), change(file, readFileSync(path.join(lib, file), "utf8")));
  }
  return dir;
}

test("the plugin that this repo installs has the patch", () => {
  expect(pluginPatchProblem()).toBeUndefined();
});

test("a plugin without the patch gets the three steps", () => {
  const unpatched = pluginCopy((_file, source) => source.replaceAll("Context.current().cancellationSignal", "undefined"));

  const problem = pluginPatchProblem(unpatched) ?? "";
  expect(problem).toContain("`@temporalio/ai-sdk` 1.24.0 is installed without teve's patch");
  expect(problem).toContain("1. Copy the patch file to `patches/@temporalio__ai-sdk@1.24.0.patch` in your project.");
  expect(problem).toContain(path.resolve(import.meta.dirname, "../patches/@temporalio__ai-sdk@1.24.0.patch"));
  expect(problem).toContain("2. Add the patch to your project's `pnpm-workspace.yaml`:");
  expect(problem).toContain("'@temporalio/ai-sdk@1.24.0': patches/@temporalio__ai-sdk@1.24.0.patch");
  expect(problem).toContain("3. Run `pnpm install`.");
  expect(problem).toContain(`Unpatched: ${path.join(unpatched, "activities.js")}`);
});

test("each part of the patch counts", () => {
  for (const [file, code] of [
    ["activities.js", "heartbeatTimer"],
    ["activities.js", "reasoningMetadata"],
    ["provider.js", "item.providerMetadata"],
  ] as const) {
    const dir = pluginCopy((name, source) => (name === file ? source.replaceAll(code, "removed") : source));
    expect(pluginPatchProblem(dir)).toContain(`Unpatched: ${path.join(dir, file)}`);
  }
});
