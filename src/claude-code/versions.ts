// Adapted from vercel-labs/durable-harness@5440b9daf1c3, packages/harness-claude-code/src/versions.ts.
// Copyright 2026 Vercel Inc. Apache-2.0; see src/vendor/durable-harness/LICENSE.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const CLAUDE_AGENT_SDK = "@anthropic-ai/claude-agent-sdk";

export const CLAUDE_AGENT_SDK_VERSION = "0.3.328";

export const CLAUDE_AGENT_SDK_INSTALL = `pnpm add ${CLAUDE_AGENT_SDK}@${CLAUDE_AGENT_SDK_VERSION}`;

export function installedPackage(name: string, from = import.meta.url): { dir: string; version?: string } | undefined {
  let dir = dirname(fileURLToPath(from));
  while (true) {
    const manifest = join(dir, "node_modules", name, "package.json");
    if (existsSync(manifest)) {
      try {
        const pkg = JSON.parse(readFileSync(manifest, "utf8")) as { name?: string; version?: string };
        if (pkg.name === name) {
          return { dir: realpathSync(dirname(manifest)), ...(pkg.version !== undefined && { version: pkg.version }) };
        }
      } catch {
      }
    }
    if (dirname(dir) === dir) return undefined;
    dir = dirname(dir);
  }
}

export const installedVersion = (name: string): string | undefined => installedPackage(name)?.version;

export function agentSdkProblem(versionOf: (name: string) => string | undefined = installedVersion): string | undefined {
  const installed = versionOf(CLAUDE_AGENT_SDK);
  if (installed === CLAUDE_AGENT_SDK_VERSION) return undefined;
  const found = installed === undefined ? "is not installed" : `is installed at ${installed}`;
  return `An agent with \`harness: "claude-code"\` needs ${CLAUDE_AGENT_SDK} ${CLAUDE_AGENT_SDK_VERSION}, which ${found}. Run: ${CLAUDE_AGENT_SDK_INSTALL}`;
}
