#!/usr/bin/env node
// Regenerate Apache-2.0 eve sources with node scripts/vendor-eve.mjs <checkout> [--dry] [--add <entry>] [--extensions].
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const checkout = process.argv[2];
const dry = process.argv.includes("--dry");
const extensionsOnly = process.argv.includes("--extensions");
const addIndex = process.argv.indexOf("--add");
const add = addIndex === -1 ? undefined : process.argv[addIndex + 1];
if (addIndex !== -1 && !add) throw new Error("Pass an eve source entry to --add.");
if (!checkout) throw new Error("Pass the path to a vercel/eve checkout.");
const eveRoot = path.resolve(checkout);
const eveSrc = path.join(eveRoot, "packages/eve/src");
const out = path.join(repo, "src/vendor/eve");

const EXTENSION_ENTRIES = [
  "public/extension/index.ts",
  "public/internal/git.ts",
  "extensions/code/sandbox.ts",
  "extensions/git/tools.ts",
];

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
  "client/session-store.ts",
  "client/session-store-state.ts",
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
  ...EXTENSION_ENTRIES,
];

const EXTENSIONS = {
  code: "packages/eve-code/extension",
  git: "packages/eve-git/extension",
};

const EXTENSION_SHIMS = {
  "eve/instructions": "extensions/shims/instructions.ts",
  "eve/tools": "extensions/shims/tools.ts",
  "eve/context": "sandbox/shims/context.ts",
  "eve/internal/git": "vendor/eve/public/internal/git.ts",
  "@opentelemetry/api": "extensions/shims/otel.ts",
};

const EXTENSION_PACKAGES = {
  "eve/extension": "@nautilusengineering/teve/extension",
  "eve/sandbox": "@nautilusengineering/teve/sandbox",
  "eve/sandbox/docker": "@nautilusengineering/teve/sandbox/docker",
  "eve/sandbox/vercel": "@nautilusengineering/teve/sandbox/vercel",
  "eve/hooks": "@nautilusengineering/teve/hooks",
  "eve/skills": "@nautilusengineering/teve/skills",
  "eve/tools/approval": "@nautilusengineering/teve/tools/approval",
  "eve/connections": "@nautilusengineering/teve/connections",
};

const EXTENSION_EDITS = {
  "extensions/code/extension/lib/project-instructions.ts": {
    from: 'head -c ${MAX_BYTES + 1} -- "$f"',
    to: 'head -c ${MAX_BYTES + 1} < "$f"',
    changed: "the import paths, and the head command to read standard input because just-bash rejects `head --`",
  },
};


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

const replaceSessionChange = "the import paths and backported replaceSession from vercel/eve#8049";
const replaceSessionExport = ["  CustomDataEvent,\n", "  CustomDataEvent,\n  ReplaceSessionOptions,\n"];
const sessionLifecycleChange = "the import paths and backported Eve 1.31 session lifecycle behavior";
const operationIdOption = "  readonly operationId?: string;\n";
const onPositionOption = "  readonly onPosition?: (position: number) => void;\n";

const SOURCE_EDITS = {
  "client/conversation.ts": {
    changed: sessionLifecycleChange,
    replacements: [["  answer(answers:", `  discardUnacceptedAnswers(): void {
    let changed = false;
    for (const [id, pending] of this.#pendingAnswers) {
      if (pending.deliveryId === undefined) {
        this.#pendingAnswers.delete(id);
        changed = true;
      }
    }
    if (changed) this.#answersChanged();
  }

  answer(answers:`]],
  },
  "client/conversation-client.ts": {
    changed: sessionLifecycleChange,
    replacements: [["  closeStream(): void {", `  advancePosition(position: number): void {
    this.#conversation.advancePosition(position);
  }

  discardUnacceptedAnswers(): void {
    this.#conversation.discardUnacceptedAnswers();
  }

  closeStream(): void {`]],
  },
  "client/optimistic-message-submissions.ts": {
    replacements: [[
      "if (row?.consumedAt !== undefined) this.#submissions.delete(id);",
      'if (row?.consumedAt !== undefined || row?.reason === "withdrawn") this.#submissions.delete(id);',
    ], ["  submit(input:", `  discardUnconfirmed(): void {
    let changed = false;
    for (const [id, submission] of this.#submissions) {
      if (submission.deliveryId === undefined && submission.error === undefined) {
        this.#submissions.delete(id);
        changed = true;
      }
    }
    if (changed) this.#publish();
  }

  submit(input:`]],
    changed: sessionLifecycleChange + " and removes withdrawn messages",
  },
  "client/types.ts": {
    changed: sessionLifecycleChange,
    replacements: [["export interface CreateSessionOptions {\n", "export interface CreateSessionOptions {\n" + operationIdOption]],
  },
  "client/session.ts": {
    changed: sessionLifecycleChange,
    replacements: [
      ["      canStreamInline ? 0 : undefined,\n", "      canStreamInline ? 0 : undefined,\n      input.operationId,\n"],
      ["  const body = options.stubs === undefined ? undefined : JSON.stringify({ stubs: options.stubs });", `  const payload = { stubs: options.stubs, operationId: options.operationId };
  const body = Object.values(payload).every((value) => value === undefined) ? undefined : JSON.stringify(payload);`],
      ["  streamStartIndex?: number,\n", "  streamStartIndex?: number,\n  operationId?: string,\n"],
      ["  if (stubs !== undefined) body.stubs = stubs;", "  if (stubs !== undefined) body.stubs = stubs;\n  if (operationId !== undefined) body.operationId = operationId;"],
      ["\n  readonly onCaughtUp?: () => void;\n", "\n  readonly onCaughtUp?: () => void;\n" + onPositionOption],
      ["    readonly onCaughtUp?: () => void;\n", "    readonly onCaughtUp?: () => void;\n  " + onPositionOption],
      ["      onCaughtUp: options?.onCaughtUp,", `      onCaughtUp: options?.onCaughtUp,
      onPosition: (position) => {
        this.#advanceStreamIndex(position);
        options?.onPosition?.(position);
      },`],
      ["      onCaughtUp: input.onCaughtUp,", "      onCaughtUp: input.onCaughtUp,\n      onPosition: input.onPosition,"],
    ],
  },
  "client/session-store-transport.ts": {
    changed: sessionLifecycleChange,
    replacements: [
      ["  readonly onCaughtUp: () => void;\n", "  readonly onCaughtUp: () => void;\n" + onPositionOption],
      ["        onCaughtUp: options.onCaughtUp,", "        onCaughtUp: options.onCaughtUp,\n        onPosition: options.onPosition,"],
    ],
  },
  "client/session-event-stream.ts": {
    changed: sessionLifecycleChange,
    replacements: [
      ["  readonly onError: (error: unknown) => void;\n", "  readonly onError: (error: unknown) => void;\n" + onPositionOption],
      ["          resolveHeaders: () => this.#headers,", `          onPosition: (position) => {
            if (!this.#controller.signal.aborted) options.onPosition?.(position);
          },
          resolveHeaders: () => this.#headers,`],
    ],
  },
  "client/index.ts": {
    changed: replaceSessionChange,
    replacements: [replaceSessionExport],
  },
  "client/session-store-state.ts": {
    changed: replaceSessionChange + " and initial creation operation IDs",
    replacements: [["export interface SessionStoreInit {\n", "export interface SessionStoreInit {\n" + operationIdOption], [
      "  readonly prepareSend?: PrepareSend;\n}",
      `  readonly prepareSend?: PrepareSend;
}

export interface ReplaceSessionOptions {
  readonly resume?: boolean;
}`,
    ]],
  },
  "client/session-store.ts": {
    changed: replaceSessionChange + " with Eve 1.31 session lifecycle behavior",
    replacements: [
      replaceSessionExport,
      ["ClientSessionState, SendTurnPayload }", "ClientSessionState, SendTurnPayload, SessionSnapshot }"],
      ["readonly #conversationClient:", "#conversationClient:"],
      ["  #externalSession: boolean;", "  #operationId: string | undefined;\n  #operationIdStartedIdle = false;\n  #externalSession: boolean;"],
      ["    this.#externalSession = init.session !== undefined;", "    this.#operationId = init.operationId;\n    this.#externalSession = init.session !== undefined;"],
      ["  newSession(): void {", "  newSession(): void {\n    this.#clearOperationId();"],
      ["      const activate = (session: SessionStoreTransport) => {", "      const activate = (session: SessionStoreTransport) => {\n        this.#clearOperationId();"],
      ["        const { session } = await client!.sessions.create({ signal });", `        const operationId = this.#operationId;
        if (operationId !== undefined) this.#operationIdStartedIdle = true;
        const { session } = await client!.sessions.create({ operationId, signal });`],
      ["      const { session, delivery } = await client!.sessions.create({", `      if (this.#operationId !== undefined && this.#operationIdStartedIdle) {
        const { session } = await client!.sessions.create({ operationId: this.#operationId, signal });
        throwIfAborted(lifetime.signal);
        const transport = createHttpSessionTransport(session);
        activate(transport);
        throwIfAborted(signal);
        this.#ensureStream(input);
        return await transport.sendTurn(input);
      }
      const { session, delivery } = await client!.sessions.create({`],
      ["        message: input.message,\n", "        message: input.message,\n        operationId: this.#operationId,\n"],
      ["      const delivery = await this.#create(input);", "      const delivery = await this.#create(input);\n      throwIfAborted(input.signal);"],
      [`        this.#callbacks.onSessionChange?.(this.#sessionState);
        this.#followAgents();`, `        this.#callbacks.onSessionChange?.(this.#sessionState);
        if (lifetime !== this.#controller) return;
        this.#followAgents();`],
      ["    this.#finishes = 0;\n    this.#abandonLine();", `    this.#finishes = 0;
    this.#messageSubmissions.discardUnconfirmed();
    this.#conversationClient.discardUnacceptedAnswers();
    this.#abandonLine();`],
      ['Omit<SessionEventStreamOptions, "onEvent" | "onError">', 'Omit<SessionEventStreamOptions, "onEvent" | "onError" | "onPosition">'],
      ["      onError: (error) => {", `      onPosition: (position) => {
        if (lifetime !== this.#controller) return;
        const before = this.#conversationClient.view.position;
        this.#conversationClient.advancePosition(position);
        if (this.#conversationClient.view.position === before) return;
        this.#callbacks.onSessionChange?.(this.#sessionState);
        if (lifetime === this.#controller && !this.#inLine) this.#publish();
      },
      onError: (error) => {`],
      ["  #observers = 0;", "  #observers = 0;\n  #replacing = false;"],
      ["  #publish(force = false): void {", "  #publish(force = false): void {\n    if (this.#replacing) return;"],
      ["  #clearSessionState(disposePrevious:", `  replaceSession(snapshot: SessionSnapshot, options?: ReplaceSessionOptions): Promise<void> {
    if (this.#externalSession || this.#client === undefined) {
      return Promise.reject(
        new Error("replaceSession() requires a store backed by an eve Client."),
      );
    }
    let stagedConversation: ConversationClient;
    let stagedEvents: SessionStreamEvent[];
    let stagedSession: SessionStoreTransport;
    try {
      stagedConversation = new ConversationClient(() => this.#publish());
      stagedEvents = snapshot.events.filter((event) => stagedConversation.hydrate(event));
      const attached = this.#client.sessions.attach(snapshot.session.sessionId, {
        streamIndex: snapshot.session.streamIndex,
        inbox: snapshot.session.inbox,
      });
      stagedSession = createHttpSessionTransport(attached);
    } catch (error) {
      return Promise.reject(toError(error));
    }
    this.#replacing = true;
    try {
      this.#clearOperationId();
      this.#streamingWhenDetached = false;
      this.#stop();
      this.#clearSessionState(true);
      this.#conversationClient = stagedConversation;
      this.#events = stagedEvents;
      this.#session = stagedSession;
      this.#error = this.#recordedFailure();
      if (this.#attached && !options?.resume) this.#followAgents();
    } finally {
      this.#replacing = false;
    }
    const lifetime = this.#controller;
    this.#callbacks.onSessionChange?.(this.#sessionState);
    if (lifetime !== this.#controller) return Promise.resolve();
    if (options?.resume) return this.resume();
    this.#publish();
    return Promise.resolve();
  }

  #clearOperationId(): void {
    this.#operationId = undefined;
    this.#operationIdStartedIdle = false;
  }

  #clearSessionState(disposePrevious:`],
    ],
  },
  "client/frameworks/react/use-eve-agent.ts": {
    changed: replaceSessionChange + " and initial creation operation IDs",
    replacements: [
      ["  type SessionStoreCallbacks,", "  type ReplaceSessionOptions,\n  type SessionStoreCallbacks,"],
      ["  SendTurnOptions,", "  SendTurnOptions,\n  SessionSnapshot,"],
      ["export type { PrepareSend };", "export type { PrepareSend, ReplaceSessionOptions, SessionSnapshot };"],
      ["  readonly auth?: ClientAuth;\n", "  readonly auth?: ClientAuth;\n" + operationIdOption],
      ["      auth: options.auth,", "      auth: options.auth,\n      operationId: options.operationId,"],
      ["  readonly newSession: () => void;", `  readonly newSession: () => void;
  readonly replaceSession: (snapshot: SessionSnapshot, options?: ReplaceSessionOptions) => Promise<void>;`],
      ["    const timeout = setTimeout(() => void store.resume().then(finish, finish), 0);", `    const timeout = setTimeout(() => {
      if (resumeOnMountRef.current) void store.resume().then(finish, finish);
    }, 0);`],
      ["    store.newSession();", `    resumeOnMountRef.current = false;
    setAutoResumePending(false);
    store.newSession();`],
      ["  const prewarm = useCallback", `  const replaceSession = useCallback(
    (nextSnapshot: SessionSnapshot, replaceOptions?: ReplaceSessionOptions) => {
      const previous = store.snapshot;
      const result = store.replaceSession(nextSnapshot, replaceOptions);
      if (store.snapshot !== previous) {
        resumeOnMountRef.current = false;
        setAutoResumePending(false);
      }
      return result;
    },
    [store],
  );
  const prewarm = useCallback`],
      ["      newSession,\n", "      newSession,\n      replaceSession,\n"],
    ],
  },
};

if (add && !ENTRIES.includes(add) && !Object.hasOwn(SOURCE_EDITS, add)) {
  throw new Error(`Unknown eve entry "${add}".`);
}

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

function mapExtensionRelative(relative) {
  const match = /^extensions\/([^/]+)\/extension\/(.+)$/.exec(relative);
  if (!match || !EXTENSIONS[match[1]]) return undefined;
  return { name: match[1], sub: match[2], src: path.join(eveRoot, EXTENSIONS[match[1]], match[2]) };
}

function resolveEve(from, spec) {
  const base = spec.startsWith("#") ? path.join(eveSrc, spec.slice(1)) : path.resolve(path.dirname(from), spec);
  const file = base.replace(/\.(js|ts)$/, ".ts");
  if (statSync(file, { throwIfNoEntry: false })?.isFile()) return file;
  const rel = path.relative(eveSrc, file);
  const ext = mapExtensionRelative(rel);
  return ext && statSync(ext.src, { throwIfNoEntry: false })?.isFile() ? ext.src : undefined;
}

const toSpecifier = (fromFile, toFile) => {
  const relative = path.relative(path.dirname(fromFile), toFile).replace(/\.ts$/, ".js");
  return relative.startsWith(".") ? relative : `./${relative}`;
};

const header = (sourcePath, changed = "the import paths") =>
  `// Copied from vercel/eve@${commit.slice(0, 12)}, ${sourcePath}.\n` +
  `// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed ${changed}.\n`;

function relativeOf(file) {
  for (const [name, dir] of Object.entries(EXTENSIONS)) {
    const root = path.join(eveRoot, dir);
    if (file === root || file.startsWith(root + path.sep)) {
      return path.join("extensions", name, "extension", path.relative(root, file));
    }
  }
  return path.relative(eveSrc, file);
}

function vendor(file) {
  const relative = relativeOf(file);
  if (copied.has(relative)) return;
  copied.set(relative, "");
  const target = path.join(out, relative);
  if (add && !extensionsOnly && relative !== add && statSync(target, { throwIfNoEntry: false })?.isFile()) {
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
      const resolvedRel = relativeOf(resolved);
      const shim = SHIMS[resolvedRel];
      if (shim) return `${lead}"${toSpecifier(target, path.join(repo, "src", shim))}"`;
      if (!resolvedRel.startsWith("extensions/")) vendor(resolved);
      return `${lead}"${toSpecifier(target, path.join(out, resolvedRel))}"`;
    }
  );
  const edit = SOURCE_EDITS[relative];
  for (const [from, to] of edit?.replacements ?? []) {
    if (!source.includes(from)) {
      throw new Error(`${relative} no longer contains ${from}. Update SOURCE_EDITS in scripts/vendor-eve.mjs.`);
    }
    source = source.replaceAll(from, to);
  }
  copied.set(relative, header(`packages/eve/src/${relative}`, edit?.changed) + source);
}

function vendorExtension(name, dir) {
  const root = path.join(eveRoot, dir);
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (/\.(test|spec)\./.test(entry.name) || entry.name.endsWith(".cjs")) continue;
      const sub = path.relative(root, full);
      const relative = path.join("extensions", name, "extension", sub);
      const target = path.join(out, relative);
      if (entry.name.endsWith(".md")) {
        copied.set(relative, readFileSync(full, "utf8"));
        continue;
      }
      if (!entry.name.endsWith(".ts")) continue;
      let source = readFileSync(full, "utf8").replace(
        /^import\s+([A-Za-z_$][\w$]*)\s+from\s+"([^"]+)\?raw";/gm,
        (_match, ident, rawSpec) => {
          const rawFile = path.resolve(path.dirname(full), rawSpec);
          return `const ${ident} = ${JSON.stringify(readFileSync(rawFile, "utf8"))};`;
        }
      );
      source = source.replace(
        /(\bfrom\s+|\bimport\(\s*|^import\s+)"([^"]+)"/gm,
        (match, lead, spec) => {
          if (EXTENSION_PACKAGES[spec]) return `${lead}"${EXTENSION_PACKAGES[spec]}"`;
          if (EXTENSION_SHIMS[spec]) return `${lead}"${toSpecifier(target, path.join(repo, "src", EXTENSION_SHIMS[spec]))}"`;
          if (spec.startsWith(".")) return `${lead}"${spec.replace(/\.ts$/, ".js")}"`;
          return match;
        }
      );
      const edit = EXTENSION_EDITS[relative];
      if (edit) {
        if (!source.includes(edit.from)) {
          throw new Error(`${dir}/${sub} no longer contains ${edit.from}. Update EXTENSION_EDITS in scripts/vendor-eve.mjs.`);
        }
        source = source.replace(edit.from, edit.to);
      }
      copied.set(relative, header(`${dir}/${sub}`, edit?.changed) + source);
    }
  };
  walk(root);
}

const partial = Boolean(add || extensionsOnly);
if (extensionsOnly) {
  for (const [name, dir] of Object.entries(EXTENSIONS)) vendorExtension(name, dir);
  for (const entry of EXTENSION_ENTRIES) vendor(path.join(eveSrc, entry));
} else if (add) {
  vendor(path.join(eveSrc, add));
} else {
  for (const entry of ENTRIES) vendor(path.join(eveSrc, entry));
  for (const [name, dir] of Object.entries(EXTENSIONS)) vendorExtension(name, dir);
}

const lines = [...copied.values()].reduce((sum, text) => sum + text.split("\n").length, 0);
console.log(`${copied.size} files, ${lines} lines, from eve ${commit.slice(0, 12)}`);
if (dry) {
  for (const relative of [...copied.keys()].sort()) console.log(`  ${relative}`);
} else {
  if (!partial) rmSync(out, { recursive: true, force: true });
  for (const [relative, text] of copied) {
    mkdirSync(path.dirname(path.join(out, relative)), { recursive: true });
    writeFileSync(path.join(out, relative), text);
  }
  for (const name of partial ? [] : ["LICENSE", "NOTICE"]) {
    writeFileSync(path.join(out, name), readFileSync(path.join(checkout, name)));
  }
}
