import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { type ClaudeSdk, MAX_TURNS_WRAP_UP_PROMPT } from "../src/claude-code/turn.js";
import { CLAUDE_AGENT_SDK, installedPackage } from "../src/claude-code/versions.js";
import { CHECKPOINT_MARKER, HANDOFF_REQUEST } from "../src/compaction.js";
import type { ClaudeTranscriptLine } from "../src/types.js";

interface ToolOutput {
  content: { type: string; text?: string; data?: string; mimeType?: string }[];
  isError?: boolean;
}

interface McpClient {
  connect(transport: unknown): Promise<void>;
  listTools(): Promise<{
    tools: {
      name: string;
      inputSchema: Record<string, unknown>;
      annotations?: { readOnlyHint?: boolean };
    }[];
  }>;
  callTool(params: object, schema: undefined, options: { timeout: number }): Promise<ToolOutput>;
  close(): Promise<void>;
}

const sdkDir = installedPackage(CLAUDE_AGENT_SDK)?.dir as string;
const requireFromSdk = createRequire(path.join(sdkDir, "package.json"));
const { Client } = requireFromSdk("@modelcontextprotocol/sdk/client/index.js") as {
  Client: new (info: { name: string; version: string }) => McpClient;
};
const { InMemoryTransport } = requireFromSdk("@modelcontextprotocol/sdk/inMemory.js") as {
  InMemoryTransport: { createLinkedPair(): [unknown, unknown] };
};

interface Store {
  append(key: { projectKey: string; sessionId: string }, lines: ClaudeTranscriptLine[]): Promise<void>;
  load(key: { projectKey: string; sessionId: string }): Promise<ClaudeTranscriptLine[] | null>;
}

const textOf = (content: string | { type: string; text?: string }[]) =>
  typeof content === "string" ? content : content.flatMap((block) => (block.type === "text" && block.text ? [block.text] : [])).join("\n\n");

const written = (output: ToolOutput) =>
  output.content.map((part) =>
    part.type === "image" ? { type: "image", source: { type: "base64", data: part.data, media_type: part.mimeType } } : part
  );

const said = (output: ToolOutput) => output.content.map((part) => part.text ?? `<${part.mimeType}>`).join("");

export interface ScriptedQuery {
  // biome-ignore lint/suspicious/noExplicitAny: the options that teve passes to the SDK.
  options: any;
  first: string;
  content: unknown;
  prior: number;
  resumed: ClaudeTranscriptLine[];
  tools: Record<string, Record<string, unknown>>;
  annotations: Record<string, { readOnlyHint?: boolean } | undefined>;
}

export const HANG = "hang";
export const REFUSED = "Invalid API key · Please run /login";
export const LIMITED_TOKEN = "sk-ant-oat01-limited";
export const LIMIT_REACHED = "You've hit your limit · resets 5pm";

export function createScriptedClaudeSdk(commandFor: (text: string) => string = (text) => text) {
  const queries: ScriptedQuery[] = [];
  const control: {
    failSummary: boolean;
    emptyWrapUp: boolean;
    contextTokens?: number | null;
    gate?: Promise<void>;
    slowQueuedTurn?: number;
  } = {
    failSummary: false,
    emptyWrapUp: false,
  };
  const usage = () => {
    if (control.contextTokens === null) return undefined;
    return control.contextTokens === undefined
      ? { input_tokens: 10, output_tokens: 5 }
      : { input_tokens: 3, cache_read_input_tokens: control.contextTokens - 5, cache_creation_input_tokens: 2, output_tokens: 5 };
  };
  const started = () => {
    const counted = usage();
    return { type: "message_start", message: counted === undefined ? {} : { usage: { ...counted, output_tokens: 1 } } };
  };
  let calls = 0;
  let crashNow: (() => void) | undefined;

  type Sent = { uuid: string; message: { content: string | { type: string; text?: string }[] } };

  async function* run(
    prompt: AsyncIterable<Sent>,
    // biome-ignore lint/suspicious/noExplicitAny: the options that teve passes to the SDK.
    options: any
  ): AsyncGenerator<unknown, void> {
    const store = options.sessionStore as Store;
    const key = { projectKey: "scripted", sessionId: (options.resume ?? options.sessionId) as string };
    const prior = options.resume === undefined ? [] : ((await store.load(key)) ?? []);
    const input = prompt[Symbol.asyncIterator]();
    let sent = (await input.next()).value as Sent;
    const held: Sent[] = [];
    let closed = false;
    let wake: (() => void) | undefined;
    void (async () => {
      for (let next = await input.next(); !next.done; next = await input.next()) {
        held.push(next.value);
        wake?.();
      }
      closed = true;
      wake?.();
    })();
    let members = [sent.uuid];
    let taken: Sent[] = [];
    let whole = textOf(sent.message.content);
    let text = commandFor(whole.startsWith(CHECKPOINT_MARKER) ? whole.slice(whole.lastIndexOf("\n\n") + 2) : whole);
    const again = prior.flatMap((line) => {
      const content = line.type === "user" ? (line.message as { content?: unknown }).content : undefined;
      return typeof content === "string" && content.startsWith("crash-then-call ") ? [content.slice("crash-then-".length)] : [];
    });
    if (whole.startsWith("[Recovery]") && again.length > 0) text = again.at(-1) as string;
    const signal = options.abortController.signal as AbortSignal;
    const stopIfAborted = () => {
      if (signal.aborted) throw new DOMException("The query was aborted.", "AbortError");
    };

    const server = options.mcpServers?.teve as { instance: { connect(transport: unknown): Promise<void> } } | undefined;
    let client: McpClient | undefined;
    const tools: ScriptedQuery["tools"] = {};
    const annotations: ScriptedQuery["annotations"] = {};
    if (server !== undefined) {
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await server.instance.connect(serverSide);
      client = new Client({ name: "scripted-claude-code", version: "1.0.0" });
      await client.connect(clientSide);
      for (const tool of (await client.listTools()).tools) {
        tools[tool.name] = tool.inputSchema;
        annotations[tool.name] = tool.annotations;
      }
    }
    queries.push({ options, first: whole, content: sent.message.content, prior: prior.length, resumed: prior, tools, annotations });

    let parent = prior.findLast((line) => line.uuid !== undefined)?.uuid ?? null;
    const write = async (line: ClaudeTranscriptLine) => {
      await store.append(key, [{ parentUuid: parent, ...line }]);
      if (line.uuid !== undefined) parent = line.uuid;
    };
    const event = (value: object) => ({ type: "stream_event", event: value, parent_tool_use_id: null });
    const result = (answer: string, more: object = {}) => ({
      type: "result",
      subtype: "success",
      is_error: false,
      result: answer,
      session_id: key.sessionId,
      user_message_uuids: [...members, ...taken.map((message) => message.uuid)],
      ...more,
    });
    const fold = async () => {
      for (const message of held.splice(0)) {
        await write({
          type: "attachment",
          uuid: randomUUID(),
          attachment: {
            type: "queued_command",
            prompt: textOf(message.message.content),
            source_uuid: message.uuid,
            commandMode: "prompt",
          },
        });
        taken.push(message);
      }
    };
    async function* say(answer: string) {
      stopIfAborted();
      yield event(started());
      yield event({ type: "content_block_start", index: 0, content_block: { type: "text" } });
      for (const delta of answer.split(/(?<= )/)) {
        yield event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: delta } });
      }
      yield event({ type: "content_block_stop", index: 0 });
      yield event({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: usage() });
      await write({
        type: "assistant",
        uuid: randomUUID(),
        message: { id: `msg_${randomUUID()}`, role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: answer }] },
      });
    }
    async function* ask(tool: string, toolInput: unknown): AsyncGenerator<unknown, string> {
      const callId = `toolu_${++calls}_${randomUUID().slice(0, 8)}`;
      yield event(started());
      yield event({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: usage() });
      await write({
        type: "assistant",
        uuid: randomUUID(),
        message: {
          id: `msg_${randomUUID()}`,
          role: "assistant",
          stop_reason: "tool_use",
          content: [{ type: "tool_use", id: callId, name: `mcp__teve__${tool}`, input: toolInput }],
        },
      });
      return callId;
    }
    const callTool = async (tool: string, toolInput: unknown, callId: string): Promise<ToolOutput> => {
      if (client === undefined || tools[tool] === undefined) {
        return { content: [{ type: "text", text: `No such tool: ${tool}` }], isError: true };
      }
      return await Promise.race([
        client.callTool({ name: tool, arguments: toolInput, _meta: { "claudecode/toolUseId": callId } }, undefined, {
          timeout: 60 * 60_000,
        }),
        new Promise<never>((_, reject) => {
          const stop = () => reject(new DOMException("The query was aborted.", "AbortError"));
          if (signal.aborted) stop();
          else signal.addEventListener("abort", stop, { once: true });
        }),
      ]);
    };

    try {
      for (let turns = 0; ; turns++) {
        await write({ type: "user", uuid: sent.uuid, message: { role: "user", content: whole } });
        if (turns > 0 && control.slowQueuedTurn !== undefined) {
          await new Promise((resolve) => setTimeout(resolve, control.slowQueuedTurn));
          stopIfAborted();
        }

        const token = options.env?.CLAUDE_CODE_OAUTH_TOKEN as string | undefined;
        if (token === LIMITED_TOKEN) {
          yield {
            type: "rate_limit_event",
            rate_limit_info: {
              status: "rejected",
              rateLimitType: "five_hour",
              unifiedWindows: { five_hour: { utilization: 1, resetsAt: 1_795_302_000, status: "rejected" } },
            },
          };
          yield { type: "assistant", error: "rate_limit", message: { content: [{ type: "text", text: LIMIT_REACHED }] } };
          yield result(LIMIT_REACHED, { subtype: "success", is_error: true });
          while (!closed) {
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
          }
          return;
        }
        if (token !== undefined) {
          yield {
            type: "rate_limit_event",
            rate_limit_info: {
              status: "allowed",
              unifiedWindows: {
                five_hour: { utilization: 0.25, resetsAt: 1_795_300_000, status: "allowed" },
                seven_day: { utilization: 0.4, resetsAt: 1_795_900_000, status: "allowed" },
              },
            },
          };
        }

        const filler = async (count: number, twice = false) => {
          for (let index = 0; index < count; index++) {
            const line = { parentUuid: parent, type: "filler", uuid: randomUUID(), filler: "f".repeat(250_000) };
            await write(line);
            if (twice) await store.append(key, [line, { type: "filler", uuid: randomUUID(), filler: "new" }]);
          }
        };
        const parallel = /^parallel (\d+) (\S+) (.+)$/s.exec(text);
        if (parallel) {
          const [, rawCount, tool, json] = parallel as unknown as [string, string, string, string];
          const count = Number(rawCount);
          const toolInput = JSON.parse(json) as unknown;
          const callIds = Array.from({ length: count }, () => `toolu_${++calls}_${randomUUID().slice(0, 8)}`);
          yield event(started());
          yield event({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: usage() });
          await write({
            type: "assistant",
            uuid: randomUUID(),
            message: {
              id: `msg_${randomUUID()}`,
              role: "assistant",
              stop_reason: "tool_use",
              content: callIds.map((callId) => ({
                type: "tool_use",
                id: callId,
                name: `mcp__teve__${tool}`,
                input: toolInput,
              })),
            },
          });
          const concurrent = annotations[tool]?.readOnlyHint === true;
          const outputs: ToolOutput[] = [];
          if (concurrent) {
            outputs.push(...(await Promise.all(callIds.map((callId) => callTool(tool, toolInput, callId)))));
          } else {
            for (const callId of callIds) {
              stopIfAborted();
              outputs.push(await callTool(tool, toolInput, callId));
            }
          }
          stopIfAborted();
          await write({
            type: "user",
            uuid: randomUUID(),
            message: {
              role: "user",
              content: callIds.map((callId, index) => ({
                type: "tool_result",
                tool_use_id: callId,
                content: outputs[index]!.content,
                is_error: outputs[index]!.isError === true,
              })),
            },
          });
          const joined = outputs.map((o) => o.content.map((part) => part.text).join("")).join(",");
          const said = `Parallel said: ${joined}`;
          yield* say(said);
          yield result(said);
        } else {
        const scripted = /^(?:write (\d+) then )?(?:repeat (\d+) )?(late |failing )?(call|crash|crash-before|crash-during|crash-then-call) (\S+) (.+)$/s.exec(text);
        if (scripted) {
          const [, lines, times, late, how, tool, json] = scripted as unknown as [
            string,
            string | undefined,
            string | undefined,
            string | undefined,
            string,
            string,
            string,
          ];
          const toolInput = JSON.parse(json) as unknown;
          await filler(Number(lines ?? 0));
          let output: ToolOutput = { content: [] };
          let stopped = false;
          const count = Number(times ?? 1);
          for (let index = 0; index < count && !stopped; index++) {
            const last = index === count - 1;
            await control.gate;
            const callId = yield* ask(tool, toolInput);
            if (last && how === "crash-before") throw new Error("Claude Code exited with code 137.");
            if (last && how === "crash-during") {
              callTool(tool, toolInput, callId).catch(() => undefined);
              await new Promise<void>((resolve) => {
                crashNow = resolve;
              });
              throw new Error("Claude Code exited with code 137.");
            }
            output = await callTool(tool, toolInput, callId);
            stopIfAborted();
            if (last && (how === "crash" || how === "crash-then-call")) throw new Error("Claude Code exited with code 137.");
            await write({
              type: "user",
              uuid: randomUUID(),
              message: {
                role: "user",
                content: [{ type: "tool_result", tool_use_id: callId, content: written(output), is_error: output.isError === true }],
              },
              toolUseResult: written(output),
            });
            const hook = options.hooks?.PostToolUse?.[0]?.hooks?.[0] as ((hook: object) => Promise<{ continue?: boolean }>) | undefined;
            const after = await hook?.({ hook_event_name: "PostToolUse", tool_name: `mcp__teve__${tool}`, tool_use_id: callId });
            stopped = after?.continue === false;
            if (!stopped && late === undefined) await fold();
          }
          if (stopped) {
            await write({ type: "attachment", uuid: randomUUID(), attachment: { type: "hook_stopped_continuation" } });
            yield result("");
          } else if (late === "failing ") {
            yield result(REFUSED, { is_error: true });
          } else {
            const heard = taken.map((message) => ` Then you said: ${textOf(message.message.content)}`).join("");
            const answer = `${output.isError ? "Tool failed" : "Tool said"}: ${said(output)}${heard}`;
            yield* say(answer);
            yield result(answer);
          }
        } else if (text === HANG) {
          yield event({ type: "message_start" });
          yield event({ type: "content_block_start", index: 0, content_block: { type: "text" } });
          while (!signal.aborted) {
            yield event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "still thinking " } });
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          stopIfAborted();
        } else if (text === "max-turns") {
          const callId = yield* ask("add", { a: 2, b: 3 });
          const output = await callTool("add", { a: 2, b: 3 }, callId);
          stopIfAborted();
          await write({
            type: "user",
            uuid: randomUUID(),
            message: {
              role: "user",
              content: [{ type: "tool_result", tool_use_id: callId, content: output.content, is_error: output.isError === true }],
            },
          });
          yield result("", { subtype: "error_max_turns", is_error: false, result: undefined });
        } else if (text === MAX_TURNS_WRAP_UP_PROMPT) {
          if (control.emptyWrapUp) {
            yield result("", { subtype: "error_max_turns", is_error: false, result: undefined });
          } else {
            const answer = "Wrapped up after step limit.";
            yield* say(answer);
            yield result(answer);
          }
        } else if (text === "refused" || (text === HANDOFF_REQUEST && control.failSummary)) {
          yield result(REFUSED, { is_error: true });
        } else if (text.startsWith("crash-after-answer ")) {
          yield* say(`You said: ${text.slice("crash-after-answer ".length)}`);
          throw new Error("Claude Code exited with code 137.");
        } else if (text === "count" || text === HANDOFF_REQUEST) {
          const earlier = prior.filter((line) => line.type === "user" && typeof (line.message as { content?: unknown })?.content === "string");
          const answer = text === "count" ? `${earlier.length} earlier messages` : `SUMMARY of ${earlier.length} messages`;
          yield* say(answer);
          yield result(answer);
        } else if (/^write \d+( twice)?$/.test(text)) {
          await filler(Number.parseInt(text.slice("write ".length), 10), text.endsWith(" twice"));
          yield* say("Written.");
          yield result("Written.");
        } else {
          const answer = whole.startsWith("[Recovery]") ? `Recovered: ${whole}` : `You said: ${whole}`;
          yield* say(answer);
          yield result(answer);
        }
        }
        while (held.length === 0 && !closed) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
        const batch = held.splice(0);
        const next = batch.at(-1);
        if (next === undefined) return;
        sent = next;
        members = batch.map((message) => message.uuid);
        taken = [];
        whole = batch.map((message) => textOf(message.message.content)).join("\n\n");
        text = commandFor(whole);
      }
    } finally {
      await client?.close().catch(() => undefined);
    }
  }

  const sdk: ClaudeSdk = { query: ({ prompt, options }) => run(prompt, options) };
  return {
    sdk,
    queries,
    control,
    crash: () => crashNow?.(),
  };
}
