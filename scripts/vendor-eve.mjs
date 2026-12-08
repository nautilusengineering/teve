#!/usr/bin/env node
// Regenerate Apache-2.0 eve sources with node scripts/vendor-eve.mjs <checkout> [--dry] [--add <entry>].
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const checkout = process.argv[2];
const dry = process.argv.includes("--dry");
const addIndex = process.argv.indexOf("--add");
const add = addIndex === -1 ? undefined : process.argv[addIndex + 1];
if (addIndex !== -1 && !add) throw new Error("Pass an eve source entry to --add.");
if (!checkout) throw new Error("Pass the path to a vercel/eve checkout.");
const eveSrc = path.join(path.resolve(checkout), "packages/eve/src");
const out = path.join(repo, "src/vendor/eve");

const ENTRIES = [
  "tools/model-output.ts",
  "tools/provided/web-search.ts",
  "tools/offload-content.ts",
  "public/sandbox/index.ts",
  "public/sandbox/provider.ts",
  "public/sandbox/docker.ts",
  "public/sandbox/vercel.ts",
  "public/sandbox/just-bash.ts",
  "sandbox/providers/default.ts",
  "sandbox/state.ts",
  "execution/sandbox/session.ts",
  "execution/sandbox/provider-files.ts",
  "execution/sandbox/provider-identity.ts",
  "execution/sandbox/truncate-output.ts",
  "execution/sandbox/logging-session.ts",
  "shared/sandbox-provider.ts",
  "shared/skill-paths.ts",
  "tools/provided/bash.ts",
  "tools/provided/read-file.ts",
  "tools/provided/write-file.ts",
  "tools/provided/edit-file.ts",
  "tools/provided/glob.ts",
  "tools/provided/grep.ts",
  "tools/provided/web-fetch.ts",
  "tools/provided/sleep.ts",
  "tools/provided/no-reply.ts",
  "tools/provided/ask-question.ts",
  "public/channels/chat-sdk/index.ts",
  "protocol/session-event.ts",
  "protocol/session-events/authoring.ts",
  "protocol/session-projection/fold.ts",
  "shared/delivery.ts",
  "channel/resolve-text.ts",
  "client/index.ts",
  "react/use-eve-agent.ts",
  "public/channels/auth.ts",
  "channel/auth/result.ts",
  "public/channels/a2a.ts",
  "runtime/connections/mcp-client.ts",
  "runtime/connections/tool-result.ts",
  "runtime/connections/principal.ts",
  "runtime/connections/authorization-complete-page.ts",
  "runtime/connections/authorization-tokens.ts",
  "shared/connection-types.ts",
  "shared/validate-authorization.ts",
  "connections/errors.ts",
  "connections/ownership.ts",
  "execution/catalog/search.ts",
  "execution/catalog/connection-auth.ts",
  "public/experimental/schedules/index.ts",
  "public/experimental/schedules/testing.ts",
  "shared/schedule-collection-tools.ts",
  "shared/session-history.ts",
  "protocol/reply-tool.ts",
  "public/schedules/index.ts",
  "shared/schedule-definition.ts",
  "harness/prompt-cache.ts",
  "harness/model-profile.ts",
  "public/events/index.ts",
  "public/sessions/index.ts",
  "public/memory/file/provider.ts",
  "public/memory/file/backends/in-memory.ts",
  "public/hooks/index.ts",
];

if (add && !ENTRIES.includes(add)) throw new Error(`Unknown eve entry "${add}".`);

const SHIMS = {
  "channel/agent-description.ts": "channels/shims/channel.ts",
  "channel/channel-operations.ts": "channels/shims/channel.ts",
  "channel/routes.ts": "channels/shims/channel.ts",
  "channel/session.ts": "channels/shims/channel.ts",
  "channel/session-not-active-error.ts": "channels/shims/channel.ts",
  "channel/types.ts": "channels/shims/channel.ts",
  "public/channels/chat-sdk/audience.ts": "channels/shims/chat-sdk.ts",
  "tracing/eve/channel-delivery-span.ts": "channels/shims/chat-sdk.ts",
  "public/definitions/channel.ts": "channels/shims/channel.ts",
  "shared/channel-context.ts": "channels/shims/channel.ts",
  "shared/channel-definition.ts": "channels/shims/channel.ts",
  "internal/nitro/routes/channel-route-context.ts": "channels/shims/channel.ts",
  "internal/invocation/owned-run.ts": "channels/shims/session.ts",
  "execution/session-event-stream.ts": "channels/shims/session.ts",
  "context/container.ts": "sandbox/shims/context.ts",
  "context/keys.ts": "sandbox/shims/context.ts",
  "internal/application/dev-environment.ts": "sandbox/shims/environment.ts",
  "internal/application/paths.ts": "sandbox/shims/environment.ts",
  "internal/application/package.ts": "sandbox/shims/environment.ts",
  "internal/application/optional-package-import.ts": "sandbox/shims/optional-package.ts",
  "internal/application/optional-package-install.ts": "sandbox/shims/optional-package.ts",
  "internal/logging.ts": "sandbox/shims/logging.ts",
  "internal/package-name.ts": "sandbox/shims/environment.ts",
  "internal/user-agent.ts": "sandbox/shims/environment.ts",
  "public/tools/index.ts": "sandbox/shims/tools.ts",
  "tools/definition.ts": "sandbox/shims/tools.ts",
  "tools/schema.ts": "sandbox/shims/tools.ts",
  "tools/tool-label.ts": "sandbox/shims/tools.ts",
  "tools/provided/framework-tool.ts": "sandbox/shims/tools.ts",
  "tools/provided/sleep-workflow.ts": "sandbox/shims/tools.ts",
  "context/session-context.ts": "connections/shims/eve.ts",
  "context/turn-principals.ts": "connections/shims/eve.ts",
  "execution/catalog/connection-entry.ts": "connections/shims/eve.ts",
  "execution/catalog/skills.ts": "connections/shims/eve.ts",
  "harness/authorization.ts": "connections/shims/eve.ts",
  "harness/execute-tool.ts": "connections/shims/eve.ts",
  "internal/mcp/forwarded-principal-header.ts": "connections/shims/eve.ts",
  "runtime/connections/approval-scope.ts": "connections/shims/eve.ts",
  "runtime/connections/events/actions.ts": "connections/shims/eve.ts",
  "runtime/connections/mcp-tracing.ts": "connections/shims/eve.ts",
  "runtime/connections/provided-arguments.ts": "connections/shims/eve.ts",
  "runtime/connections/registry-types.ts": "connections/shims/eve.ts",
  "runtime/connections/resolve-authorization.ts": "connections/shims/eve.ts",
  "runtime/connections/scoped-authorization.ts": "connections/shims/eve.ts",
  "runtime/types.ts": "connections/shims/eve.ts",
  "shared/connection-events.ts": "connections/shims/eve.ts",
  "protocol/catalog-tools.ts": "connections/catalog-tools.ts",
  "approval/definition.ts": "schedules/shims/eve.ts",
  "channel/compiled-channel.ts": "schedules/shims/eve.ts",
  "execution/hosts.ts": "schedules/shims/eve.ts",
  "internal/authored-module.ts": "schedules/shims/eve.ts",
  "public/definitions/schedule.ts": "schedules/shims/eve.ts",
  "public/schedules/providers/vercel.ts": "schedules/shims/eve.ts",
  "runtime/schedules/dispatch-occurrence.ts": "schedules/shims/eve.ts",
  "runtime/sessions/runtime-context-keys.ts": "schedules/shims/eve.ts",
  "shared/agent-definition.ts": "schedules/shims/eve.ts",
  "public/memory/index.ts": "memory/shims/eve.ts",
  "public/memory/file/backends/default.ts": "memory/shims/eve.ts",
  "dynamic/definition.ts": "hooks/shims/dynamic.ts",
};

const PACKAGES = {
  "#compiled/@vercel/sandbox/index.js": "@vercel/sandbox",
  "#compiled/@vercel/oidc/index.js": "@vercel/oidc",
  "#compiled/zod/index.js": "zod",
  "#compiled/jose/index.js": "jose",
  "#compiled/@ai-sdk/mcp/index.js": "@ai-sdk/mcp",
  "#compiled/chat/index.js": "chat",
  "#compiled/@standard-schema/spec/index.js": "@standard-schema/spec",
};

const commit = execFileSync("git", ["-C", checkout, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const copied = new Map();

function resolveEve(from, spec) {
  const base = spec.startsWith("#") ? path.join(eveSrc, spec.slice(1)) : path.resolve(path.dirname(from), spec);
  const file = base.replace(/\.(js|ts)$/, ".ts");
  // A specifier that names no file is sample code in a comment. Leave it alone.
  return statSync(file, { throwIfNoEntry: false })?.isFile() ? file : undefined;
}

const toSpecifier = (fromFile, toFile) => {
  const relative = path.relative(path.dirname(fromFile), toFile).replace(/\.ts$/, ".js");
  return relative.startsWith(".") ? relative : `./${relative}`;
};

function vendor(file) {
  const relative = path.relative(eveSrc, file);
  if (copied.has(relative)) return;
  copied.set(relative, "");
  const target = path.join(out, relative);
  if (add && relative !== add && statSync(target, { throwIfNoEntry: false })?.isFile()) {
    copied.delete(relative);
    return;
  }
  let source = readFileSync(file, "utf8").replace(
    /(\bfrom\s+|\bimport\(\s*|^import\s+)"([^"]+)"/gm,
    (match, lead, spec) => {
      if (PACKAGES[spec]) return `${lead}"${PACKAGES[spec]}"`;
      if (!spec.startsWith("#") && !spec.startsWith(".")) return match;
      const resolved = resolveEve(file, spec);
      if (!resolved) return match;
      const shim = SHIMS[path.relative(eveSrc, resolved)];
      if (shim) return `${lead}"${toSpecifier(target, path.join(repo, "src", shim))}"`;
      vendor(resolved);
      return `${lead}"${toSpecifier(target, path.join(out, path.relative(eveSrc, resolved)))}"`;
    }
  );
  if (relative === "tools/offload-content.ts") {
    // just-bash's stat prints %Y literally. Use ls for modification order and
    // wc for sizes so the same retention works across sandbox providers.
    source = source
      .replace(/command: `find .*MAX_LISTING_BYTES\}`,/, () =>
        'command: `ls -1tr ${RESULTS_DIRECTORY} | while IFS= read -r name; do file="${RESULTS_DIRECTORY}/$name"; if [ -f "$file" ]; then printf "%s %s\\\\n" "$(wc -c < "$file")" "$file"; fi; done | head -c ${MAX_LISTING_BYTES}`,')
      .replace("readonly modified: number; ", "")
      .replace('const match = /^(\\d+) (\\d+) (.+)$/.exec(line);', 'const match = /^\\s*(\\d+) (.+)$/.exec(line);')
      .replaceAll("match[3]", "match[2]")
      .replace("bytes: Number(match[2]), modified: Number(match[1])", "bytes: Number(match[1])")
      .replace(/\n    \.sort\(\(a, b\) => a\.modified[^\n]+;/, ";");
  }
  copied.set(
    relative,
    `// Copied from vercel/eve@${commit.slice(0, 12)}, packages/eve/src/${relative}.\n` +
      "// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.\n" +
      (relative === "tools/offload-content.ts" ? "// teve adapted the file listing for just-bash.\n" : "") +
      source
  );
}

for (const entry of add ? [add] : ENTRIES) vendor(path.join(eveSrc, entry));

// Apply the channel event search port before replacing any vendored files.
const catalogPath = "execution/catalog/search.ts";
if (copied.has(catalogPath)) {
  const scratch = mkdtempSync(path.join(tmpdir(), "teve-eve-catalog-"));
  const file = path.join(scratch, "search.ts");
  try {
    writeFileSync(file, copied.get(catalogPath));
    execFileSync("git", ["apply", path.join(repo, "scripts/eve-subscription-search.patch")], { cwd: scratch });
    copied.set(catalogPath, readFileSync(file, "utf8"));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const lines = [...copied.values()].reduce((sum, text) => sum + text.split("\n").length, 0);
console.log(`${copied.size} files, ${lines} lines, from eve ${commit.slice(0, 12)}`);
if (dry) {
  for (const relative of [...copied.keys()].sort()) console.log(`  ${relative}`);
} else {
  if (!add) rmSync(out, { recursive: true, force: true });
  for (const [relative, text] of copied) {
    mkdirSync(path.dirname(path.join(out, relative)), { recursive: true });
    writeFileSync(path.join(out, relative), text);
  }
  for (const name of add ? [] : ["LICENSE", "NOTICE"]) {
    writeFileSync(path.join(out, name), readFileSync(path.join(checkout, name)));
  }
}
