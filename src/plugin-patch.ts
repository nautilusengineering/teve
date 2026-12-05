// pnpm applies dependency patches at the consuming workspace. Check the installed adapter before the
// worker polls.
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PLUGIN_VERSION = "1.24.0";

const PATCH_FILE = `@temporalio__ai-sdk@${PLUGIN_VERSION}.patch`;

const PATCHED_CODE: Readonly<Record<string, readonly string[]>> = {
  "activities.js": ["Context.current().cancellationSignal", "heartbeatTimer", "reasoningMetadata"],
  "provider.js": ["item.providerMetadata"],
};

function installedPluginLib(): string {
  return path.dirname(createRequire(import.meta.url).resolve("@temporalio/ai-sdk"));
}

function shippedPatch(): string {
  return fileURLToPath(new URL(`../patches/${PATCH_FILE}`, import.meta.url));
}

export function pluginPatchProblem(lib: string = installedPluginLib()): string | undefined {
  const missing = Object.entries(PATCHED_CODE).flatMap(([file, code]) => {
    const source = readFileSync(path.join(lib, file), "utf8");
    return code.some((piece) => !source.includes(piece)) ? [path.join(lib, file)] : [];
  });
  if (missing.length === 0) return undefined;

  const patch = shippedPatch();
  return [
    `teve cannot start a worker: \`@temporalio/ai-sdk\` ${PLUGIN_VERSION} is installed without teve's patch.`,
    'Without the patch, a model call fails with `TypeError: RequestInit: Expected signal ("{}") to be an instance of AbortSignal`.',
    "pnpm does not apply the patch of a dependency, so apply it in your project:",
    "",
    `1. Copy the patch file to \`patches/${PATCH_FILE}\` in your project.${existsSync(patch) ? ` teve ships it at ${patch}` : " It is in `patches/` of the teve repo."}`,
    "2. Add the patch to your project's `pnpm-workspace.yaml`:",
    "",
    "     patchedDependencies:",
    `       '@temporalio/ai-sdk@${PLUGIN_VERSION}': patches/${PATCH_FILE}`,
    "",
    "3. Run `pnpm install`.",
    "",
    `Unpatched: ${missing.join(", ")}`,
  ].join("\n");
}
