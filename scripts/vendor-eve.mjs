#!/usr/bin/env node
// Regenerate Apache-2.0 eve sources with node scripts/vendor-eve.mjs <checkout> [--dry] [--add <entry>].
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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
  "sandbox/runtime/session.ts",
  "sandbox/runtime/provider-files.ts",
  "sandbox/runtime/provider-identity.ts",
  "sandbox/runtime/truncate-output.ts",
  "sandbox/runtime/logging-session.ts",
  "shared/sandbox-provider.ts",
  "sandbox/skill-paths.ts",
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
  "shared/resolve-text.ts",
  "client/index.ts",
  "client/frameworks/react/use-eve-agent.ts",
  "public/channels/auth.ts",
  "channel/auth/result.ts",
  "public/channels/a2a.ts",
  "connections/runtime/mcp-client.ts",
  "connections/runtime/mcp-client-pool.ts",
  "connections/runtime/tool-result.ts",
  "connections/runtime/principal.ts",
  "connections/runtime/authorization-callback-page.ts",
  "connections/runtime/authorization-tokens.ts",
  "shared/connection-types.ts",
  "shared/validate-authorization.ts",
  "connections/errors.ts",
  "shared/connection-ownership.ts",
  "execution/catalog/search.ts",
  "execution/catalog/connection-auth.ts",
  "public/schedules/index.ts",
  "public/schedules/dynamic.ts",
  "public/schedules/testing.ts",
  "shared/schedule-collection-tools.ts",
  "shared/session-history.ts",
  "internal/session-history.ts",
  "protocol/reply-tool.ts",
  "definitions/authoring/schedule-definition.ts",
  "execution/model-port/prompt-cache.ts",
  "execution/model-port/model-profile.ts",
  "public/events/index.ts",
  "public/sessions/index.ts",
  "memory/file/provider.ts",
  "memory/file/backends/in-memory.ts",
  "public/hooks/index.ts",
];

if (add && !ENTRIES.includes(add)) throw new Error(`Unknown eve entry "${add}".`);

const SHIMS = {
  "channel/agent-description.ts": "channels/shims/channel.ts",
  "channel/channel-operations.ts": "channels/shims/channel.ts",
  "channel/routes.ts": "channels/shims/channel.ts",
  "channel/session.ts": "channels/shims/channel.ts",
  "shared/session-not-active-error.ts": "channels/shims/channel.ts",
  "channel/types.ts": "channels/shims/channel.ts",
  "channels/chat-sdk/audience.ts": "channels/shims/chat-sdk.ts",
  "instrumentation/tracing/eve/channel-delivery-span.ts": "channels/shims/chat-sdk.ts",
  "definitions/authoring/channel.ts": "channels/shims/channel.ts",
  "shared/channel-context.ts": "channels/shims/channel.ts",
  "shared/channel-definition.ts": "channels/shims/channel.ts",
  "shared/channel-subscriptions.ts": "channels/shims/channel.ts",
  "channel/route-context.ts": "channels/shims/channel.ts",
  "hosts/workflow/invocation/owned-run.ts": "channels/shims/session.ts",
  "execution/session-event-stream.ts": "channels/shims/session.ts",
  "context/container.ts": "sandbox/shims/context.ts",
  "context/keys.ts": "sandbox/shims/context.ts",
  "hosts/workflow/retryable-error.ts": "sandbox/shims/environment.ts",
  "internal/application/dev-environment.ts": "sandbox/shims/environment.ts",
  "internal/application/paths.ts": "sandbox/shims/environment.ts",
  "internal/application/package.ts": "sandbox/shims/environment.ts",
  "internal/application/optional-package-import.ts": "sandbox/shims/optional-package.ts",
  "internal/application/optional-package-install.ts": "sandbox/shims/optional-package.ts",
  "context/logging.ts": "sandbox/shims/logging.ts",
  "shared/package-name.ts": "sandbox/shims/environment.ts",
  "internal/user-agent.ts": "sandbox/shims/environment.ts",
  "public/tools/index.ts": "sandbox/shims/tools.ts",
  "tools/definition.ts": "sandbox/shims/tools.ts",
  "tools/schema.ts": "sandbox/shims/tools.ts",
  "tools/tool-label.ts": "sandbox/shims/tools.ts",
  "tools/provided/framework-tool.ts": "sandbox/shims/tools.ts",
  "tools/provided/prepare-json-schema.ts": "sandbox/shims/tools.ts",
  "hosts/workflow/tools/provided/sleep-workflow.ts": "sandbox/shims/tools.ts",
  "context/session-context.ts": "connections/shims/eve.ts",
  "context/turn-principals.ts": "connections/shims/eve.ts",
  "execution/catalog/connection-entry.ts": "connections/shims/eve.ts",
  "execution/catalog/skills.ts": "connections/shims/eve.ts",
  "execution/catalog/subscription-tools.ts": "connections/shims/eve.ts",
  "harness/authorization.ts": "connections/shims/eve.ts",
  "harness/execute-tool.ts": "connections/shims/eve.ts",
  "channel/mcp-forwarded-principal-header.ts": "connections/shims/eve.ts",
  "connections/runtime/approval-scope.ts": "connections/shims/eve.ts",
  "connections/runtime/mcp-tool-catalog-cache.ts": "connections/shims/eve.ts",
  "runtime/subscriptions/actions.ts": "connections/shims/eve.ts",
  "runtime/subscriptions/tools.ts": "connections/shims/eve.ts",
  "runtime/subscriptions/event-definitions.ts": "connections/shims/eve.ts",
  "connections/runtime/mcp-tracing.ts": "connections/shims/eve.ts",
  "connections/runtime/provided-arguments.ts": "connections/shims/eve.ts",
  "shared/connection-registry.ts": "connections/shims/eve.ts",
  "connections/runtime/resolve-authorization.ts": "connections/shims/eve.ts",
  "connections/runtime/scoped-authorization.ts": "connections/shims/eve.ts",
  "runtime/types.ts": "connections/shims/eve.ts",
  "shared/connection-events.ts": "connections/shims/eve.ts",
  "protocol/catalog-tools.ts": "connections/catalog-tools.ts",
  "approval/definition.ts": "schedules/shims/eve.ts",
  "channel/compiled-channel.ts": "schedules/shims/eve.ts",
  "execution/hosts.ts": "schedules/shims/eve.ts",
  "internal/authored-module.ts": "schedules/shims/eve.ts",
  "definitions/authoring/schedule.ts": "schedules/shims/eve.ts",
  "schedules/providers/vercel.ts": "schedules/shims/eve.ts",
  "schedules/runtime/dispatch-occurrence.ts": "schedules/shims/eve.ts",
  "runtime/sessions/runtime-context-keys.ts": "schedules/shims/eve.ts",
  "shared/agent-definition.ts": "schedules/shims/eve.ts",
  "memory/index.ts": "memory/shims/eve.ts",
  "memory/file/backends/default.ts": "memory/shims/eve.ts",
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
  const source = readFileSync(file, "utf8").replace(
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
  copied.set(
    relative,
    `// Copied from vercel/eve@${commit.slice(0, 12)}, packages/eve/src/${relative}.\n` +
      "// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.\n" +
      source
  );
}

for (const entry of add ? [add] : ENTRIES) vendor(path.join(eveSrc, entry));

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
