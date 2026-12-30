import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { wrapLanguageModel, type LanguageModelMiddleware } from "ai";
import type { Client } from "@temporalio/client";
import { ApplicationFailure } from "@temporalio/common";
import { historyToJSON } from "@temporalio/common/lib/proto-utils.js";
import { MockActivityEnvironment, TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime } from "@temporalio/worker";
import { convertArrayToReadableStream, MockLanguageModelV4, MockProviderV4 } from "ai/test";
import { expect, test, vi } from "vitest";
import { clearSession, getMessages, sendMessage, sessionWorkflowId } from "../src/client.js";
import { estimateTokens } from "../src/compaction.js";
import { temporalCliPath } from "../src/connect.js";
import { defineTool } from "../src/define.js";
import { localToolArtifactStore } from "../src/local-tool-artifacts.js";
import { chatgptSubscriptionModel } from "../src/models/chatgpt.js";
import { artifactScope, resolveToolArtifact, storeToolArtifact, updateToolArtifactLease } from "../src/tool-artifacts.js";
import { toolMediaMiddleware } from "../src/tool-media-middleware.js";
import { toolOutput, toolOutputPart } from "../src/tools/index.js";
import { isToolResultViews } from "../src/tools/result.js";
import { projectStoredToolResult } from "../src/tools/media-result.js";
import { WEB_SEARCH_TOOL_ID } from "../src/tools/provider-tool-id.js";
import { providerToolMiddleware } from "../src/tools/provider-tools.js";
import { setupModelActivity } from "./model-activity-harness.js";
import { DEFAULT_TASK_QUEUE, SESSION_WORKFLOW } from "../src/types.js";
import { AgentRegistry, createTeveWorker } from "../src/worker.js";
import { copyFixture } from "./helpers.js";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDaQAAAAASUVORK5CYII=";
const context = { callId: "call", toolName: "screenshot", getSandbox: async () => undefined };
const signal = new AbortController().signal;
const descriptor = { kind: "media", mediaType: "image/png" } as const;
const bytes = Buffer.from(png, "base64");
const large = new Uint8Array(2 * 1024 * 1024);
const tool = defineTool({
  description: "Provides a file.",
  inputSchema: {},
  execute: () => png,
  toModelOutput: (output) => toolOutput.content([toolOutputPart.file(output, { mediaType: "image/png" })]),
});

test("stages file snapshots and redacts client media, including when storage is unavailable", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "teve-artifacts-"));
  const store = localToolArtifactStore(directory);
  const scoped = { namespace: "default", workflowId: "teve:agent:session", firstRunId: "first-run" };
  const storage = { project: "media", store };
  const target = { store, scope: artifactScope(storage.project, scoped.namespace, scoped.workflowId, scoped.firstRunId), expiresAt: Date.now() + 60_000 };
  try {
    const views = await projectStoredToolResult(tool, png, context, { target, signal });
    expect(isToolResultViews(views)).toBe(true);
    expect(isToolResultViews({
      ...views, modelOutput: { type: "content", value: [{ type: "file", data: bytes, mediaType: "image/png" }] },
    })).toBe(false);
    const ref = views.attachments![0]!;
    expect(views.clientOutput).toEqual(ref);
    expect(views.modelOutput).toMatchObject({ type: "content", value: [{ data: { reference: { teve: ref.handle } } }] });
    expect(JSON.stringify(views)).not.toContain(png);
    const image = { type: "file", mediaType: "image/png" };
    expect(estimateTokens(views.modelOutput)).toBe(estimateTokens({ type: "content", value: [image] }) + 1);

    const pdf = Buffer.from("%PDF-1.7\n1 0 obj<</Type /Page>>endobj\n2 0 obj<</Type /Page>>endobj\n")
      .toString("base64");
    const pdfPart = { type: "file", mediaType: "application/pdf" };
    const document = await projectStoredToolResult({
      ...tool, toModelOutput: () => toolOutput.content([toolOutputPart.file(pdf, { mediaType: pdfPart.mediaType })]),
    }, pdf, context, { target, signal });
    expect(estimateTokens(document.modelOutput)).toBe(estimateTokens({ type: "content", value: [pdfPart] }) + 6_000);
    expect(await resolveToolArtifact(storage, { ...scoped, workflowId: "teve:agent:other" }, ref.handle)).toBeUndefined();
    expect(await resolveToolArtifact(storage, scoped, ref.handle)).toMatchObject({ descriptor: ref, bytes: new Uint8Array(bytes) });
    const noStore = await projectStoredToolResult(tool, png, context, { signal });
    expect(noStore.clientOutput).toMatchObject({ type: "result-unavailable" });
    expect(noStore.modelOutput).toMatchObject({ type: "error-text", value: expect.stringContaining("artifact store") });

    const pngWithSize = (width: number, height: number) => {
      const sized = Buffer.from(bytes);
      sized.writeUInt32BE(width, 16);
      sized.writeUInt32BE(height, 20);
      return sized.toString("base64");
    };
    const maxEdge = await projectStoredToolResult(tool, pngWithSize(8000, 8000), context, { target, signal });
    expect(maxEdge.attachments).toHaveLength(1);

    for (const file of [
      toolOutputPart.file(png, { mediaType: "image/jpeg" }),
      toolOutputPart.file("AAAA".repeat(1024 * 1024 + 1), { mediaType: "image/png" }),
      toolOutputPart.file(pngWithSize(8001, 1), { mediaType: "image/png" }),
      toolOutputPart.file(pngWithSize(1, 8001), { mediaType: "image/png" }),
      toolOutputPart.fileUrl("https://127.0.0.1/private?signature=secret", { mediaType: "image/png" }),
    ]) {
      const raw = file.type === "file" && (file.data.type === "data" ? file.data.data : file.data.url);
      const invalid = await projectStoredToolResult({ ...tool, toModelOutput: () => toolOutput.content([file]) },
        raw, context, { target, signal });
      expect(invalid.attachments).toBeUndefined();
      expect(invalid.clientOutput).toMatchObject({ type: "result-unavailable" });
      expect(invalid.modelOutput).toMatchObject({ type: "content", value: [{ text: expect.stringContaining("could not be stored") }] });
    }

    const failed = await projectStoredToolResult({
      ...tool,
      toModelOutput() {
        toolOutputPart.file(png, { mediaType: "image/png" });
        throw new Error("Projection failed after declaring a file.");
      },
    }, { png }, context, { target, signal });
    expect(failed.clientOutput).toMatchObject({ png: { type: "result-unavailable" } });
    expect(JSON.stringify(failed)).not.toContain(png);
    const rawFile = { bytes, dataUrl: `data:image/png;base64,${png}` };
    const aliases = await projectStoredToolResult({
      ...tool, toModelOutput: () => toolOutput.content([toolOutputPart.file(png, { mediaType: "image/png" })]),
    }, rawFile, context, { target, signal });
    expect(aliases.clientOutput).toMatchObject({ bytes: ref, dataUrl: ref });

    const anotherWorker = localToolArtifactStore(directory);
    try {
      expect(await resolveToolArtifact({ ...storage, store: anotherWorker }, scoped, ref.handle)).toBeDefined();
      const attempts = await Promise.allSettled(Array.from({ length: 16 }, (_, index) => storeToolArtifact(
        index % 2 ? store : anotherWorker, target.scope, large, { ...descriptor, filename: `${index}.png` }, target.expiresAt
      )));
      // 24 MiB holds the first file and 11 of these.
      expect(attempts.filter(({ status }) => status === "fulfilled")).toHaveLength(11);
      expect(await storeToolArtifact(store, target.scope, bytes, descriptor, target.expiresAt)).toEqual(ref);
      const restarted = { ...scoped, firstRunId: "next-session-run" };
      const restartedScope = artifactScope(storage.project, restarted.namespace, restarted.workflowId, restarted.firstRunId);
      expect(await resolveToolArtifact(storage, restarted, ref.handle)).toBeUndefined();
      const fresh = await storeToolArtifact(store, restartedScope, bytes, descriptor, target.expiresAt);
      expect(fresh.handle).not.toBe(ref.handle);
      await store.lease(target.scope, Date.now() + 60_000, "close");
      await expect(storeToolArtifact(store, target.scope, bytes, descriptor, target.expiresAt))
        .rejects.toThrow("lease is closed");
      await store.lease(target.scope, Date.now() - 1, "close");
      await store.lease(target.scope, target.expiresAt, "extend");
      expect(await resolveToolArtifact(storage, restarted, fresh.handle)).toBeDefined();
      expect(await resolveToolArtifact({ ...storage, store: anotherWorker }, scoped, ref.handle)).toBeUndefined();
    } finally {
      anotherWorker.close();
    }
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("archives the full client result over 768 KiB while shortening large model text", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "teve-full-result-"));
  const store = localToolArtifactStore(directory);
  const storage = { project: "results", store };
  const scoped = { namespace: "default", workflowId: "teve:agent:large", firstRunId: "first-run" };
  const target = {
    store,
    scope: artifactScope(storage.project, scoped.namespace, scoped.workflowId, scoped.firstRunId),
    expiresAt: Date.now() + 60_000,
  };
  const output = "😀".repeat(200_000);
  const definition = { toModelOutput: () => toolOutput.content([toolOutputPart.text(output)]) };
  try {
    const archived = await projectStoredToolResult(definition, output, context, { target, signal });
    const inline = await projectStoredToolResult(definition, output, context, { signal });
    expect(archived.clientOutput).toMatchObject({ type: "result-unavailable", reason: "inline-limit" });
    expect(inline.clientOutput).toEqual(archived.clientOutput);
    expect(inline.fullResult).toBeUndefined();
    expect(archived.modelOutput).toMatchObject({ type: "text", value: expect.stringContaining("Tool output shortened by") });
    expect(Buffer.byteLength(JSON.stringify(archived.modelOutput))).toBeLessThanOrEqual(768 * 1024);
    const stored = await resolveToolArtifact(storage, scoped, archived.fullResult!.handle);
    expect(stored?.descriptor.kind).toBe("result");
    expect(Buffer.from(stored!.bytes).toString()).toBe(JSON.stringify(output));
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("passes the session quota to adapters and bounds an unresponsive lease", async () => {
  const put = vi.fn(async () => {});
  const lease = vi.fn((_scope: string, _expiresAt: number, _operation: string, _signal: AbortSignal) =>
    new Promise<void>(() => {}));
  const store = { put, lease, releaseMedia: async () => {}, read: async () => undefined };
  const scope = "scope";
  const expiresAt = Date.now() + 60_000;
  await storeToolArtifact(store, scope, bytes, descriptor, expiresAt);
  expect(put).toHaveBeenCalledWith(scope, expect.anything(), expiresAt, { maxObjects: Infinity, maxBytes: 24 * 1024 * 1024 });
  await storeToolArtifact(store, scope, bytes, { ...descriptor, kind: "result" }, expiresAt);
  expect(put).toHaveBeenLastCalledWith(scope, expect.anything(), expiresAt, { maxObjects: 16, maxBytes: 8 * 1024 * 1024 });

  vi.useFakeTimers();
  try {
    const timedOut = expect(updateToolArtifactLease({ store, scope, expiresAt }, "extend")).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(2_000);
    await timedOut;
    expect(lease.mock.calls[0]?.[3].aborted).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

test("released media remains readable until its own expiry and reserves quota if written again", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "teve-media-lease-"));
  const store = localToolArtifactStore(directory);
  const clock = vi.spyOn(Date, "now").mockReturnValue(10_000);
  try {
    const scope = "project/session";
    const first = await storeToolArtifact(store, scope, large, { ...descriptor, filename: "first.png" }, 20_000);
    await store.releaseMedia(scope, [first.handle], signal);
    await store.lease(scope, 40_000, "extend", signal);
    expect(await store.read(scope, first.handle)).toBeDefined();
    for (let i = 0; i < 12; i++) {
      await storeToolArtifact(store, scope, large, { ...descriptor, filename: `new-${i}.png` }, 40_000);
    }
    await expect(storeToolArtifact(store, scope, large, { ...descriptor, filename: "first.png" }, 40_000))
      .rejects.toThrow("reached its artifact quota");
    clock.mockReturnValue(20_001);
    expect(await store.read(scope, first.handle)).toBeUndefined();
  } finally {
    clock.mockRestore();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("real adapters receive nested media or one user message after the full tool group", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "teve-media-routes-"));
  const store = localToolArtifactStore(directory);
  const workflowId = "teve:agent:routes";
  const firstRunId = "first-run";
  const client = { withAbortSignal: (_signal: AbortSignal, fn: () => Promise<unknown>) => fn(), workflow: {
    withDeadline: (_deadline: number, fn: () => Promise<unknown>) => fn(),
    getHandle: () => ({ describe: async () => ({ raw: { workflowExecutionInfo: { firstRunId } } }) }),
  } } as unknown as Client;
  const activity = new MockActivityEnvironment(
    { namespace: "default", workflowExecution: { workflowId, runId: "test" } },
    { logger: new DefaultLogger("ERROR"), client },
  );
  const storage = { project: "routes", store };
  const scope = artifactScope(storage.project, "default", workflowId, firstRunId);
  const expires = Date.now() + 60_000;
  try {
    const image = await storeToolArtifact(store, scope, bytes, descriptor, expires);
    const pdf = await storeToolArtifact(store, scope, Buffer.from("%PDF-1.4\n1 0 obj << /Type /Page >> endobj"), {
      kind: "media", mediaType: "application/pdf", filename: "read.pdf",
    }, expires);
    const ref = (file: typeof image) => ({
      type: "file" as const,
      data: { type: "reference" as const, reference: { teve: file.handle } },
      mediaType: file.mediaType, filename: file.filename,
    });
    type Prompt = Parameters<NonNullable<LanguageModelMiddleware["transformParams"]>>[0]["params"]["prompt"];
    const prompt: Prompt = [
      { role: "user", content: [{ type: "text", text: "Read the files." }] },
      { role: "assistant", content: [
        { type: "tool-call", toolName: "snapshot", toolCallId: "first", input: {} },
        { type: "tool-call", toolName: "snapshot", toolCallId: "second", input: {} },
      ] },
      { role: "tool", content: [{ type: "tool-result", toolName: "snapshot", toolCallId: "first",
        output: { type: "content", value: [ref(image)] } }] },
      { role: "tool", content: [{ type: "tool-result", toolName: "snapshot", toolCallId: "second",
        output: { type: "content", value: [ref(pdf)] } }] },
    ];
    let body: Record<string, unknown> | undefined;
    const fetch: typeof globalThis.fetch = async (_url, options) => {
      body = JSON.parse(String(options?.body));
      return Response.json({ error: { message: "The adapter test rejected the request." } }, { status: 400 });
    };
    const anthropic = createAnthropic({ apiKey: "test", fetch });
    const openai = createOpenAI({ apiKey: "test", fetch });
    const middleware = toolMediaMiddleware(storage);
    const request = async (route: Parameters<typeof wrapLanguageModel>[0]["model"]) => {
      body = undefined;
      const model = wrapLanguageModel({ model: route, middleware });
      await expect(activity.run(async () => await model.doGenerate({ prompt }))).rejects.toMatchObject({ statusCode: 400 });
      expect(body).toBeDefined();
      expect(JSON.stringify(body)).not.toContain(image.handle);
      return body!;
    };
    const nested = await request(anthropic("claude-sonnet-4-6"));
    expect(nested.messages).toContainEqual(expect.objectContaining({ role: "user", content: expect.arrayContaining([
      expect.objectContaining({ type: "tool_result", tool_use_id: "first", content: [expect.objectContaining({ type: "image" })] }),
      expect.objectContaining({ type: "tool_result", tool_use_id: "second", content: [expect.objectContaining({ type: "document" })] }),
    ]) }));
    const fable = await request(anthropic("claude-fable-5-2"));
    expect(fable.messages).toEqual(nested.messages);
    const responses = await request(openai.responses("gpt-4.1"));
    expect(responses.input).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "function_call_output", call_id: "first", output: [expect.objectContaining({ type: "input_image" })] }),
      expect.objectContaining({ type: "function_call_output", call_id: "second", output: [expect.objectContaining({ type: "input_file" })] }),
    ]));
    const six = await request(openai.responses("gpt-6.2-sol"));
    expect(six.input).toEqual(responses.input);
    const plan = await request(chatgptSubscriptionModel({ model: "gpt-6.2-sol", getToken: async () => ({ token: "test" }), fetch }));
    expect(plan.input).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "function_call_output", call_id: "first", output: [expect.objectContaining({ type: "input_image" })] }),
      expect.objectContaining({ type: "function_call_output", call_id: "second", output: [
        expect.objectContaining({ type: "input_text", text: expect.stringContaining("unavailable on this model route") }),
      ] }),
    ]));
    const chat = await request(openai.chat("gpt-4.1"));
    expect((chat.messages as unknown[]).slice(-3)).toEqual([
      expect.objectContaining({ role: "tool", tool_call_id: "first", content: expect.stringContaining("follows this tool result") }),
      expect.objectContaining({ role: "tool", tool_call_id: "second", content: expect.stringContaining("unavailable on this model route") }),
      expect.objectContaining({ role: "user", content: expect.arrayContaining([expect.objectContaining({ type: "image_url" })]) }),
    ]);
    const userFile = { ...ref(pdf), data: { type: "data" as const, data: Buffer.from("/Type /Page ".repeat(40)) } };
    const userMessage: Prompt[number] = { role: "user", content: [userFile] };
    const error = ApplicationFailure.nonRetryable("provider refused", "ModelRefused");
    const mock = new MockLanguageModelV4({
      provider: "openai.responses",
      modelId: "gpt-4.1",
      doGenerate: async () => { throw error; },
      doStream: async () => ({ stream: convertArrayToReadableStream<Part>([{ type: "error", error }]) }),
    });
    const wrapped = wrapLanguageModel({ model: mock, middleware });
    await activity.run(async () => {
      await expect(wrapped.doGenerate({ prompt: [userMessage, ...prompt] })).rejects.toBe(error);
      expect(mock.doGenerateCalls[0]?.prompt[0]).toEqual(userMessage);
      const streamed = await wrapped.doStream({ prompt });
      await expect(streamed.stream.getReader().read()).rejects.toBe(error);
      await expect(wrapped.doGenerate({ prompt: [userMessage] })).rejects.toBe(error);
      expect(mock.doGenerateCalls[1]?.prompt[0]).toBe(userMessage);
    });

    const shots = await Promise.all(["image/jpeg", "image/gif", "image/webp"].map(async (mediaType) =>
      ref(await storeToolArtifact(store, scope, Buffer.from(mediaType), { kind: "media", mediaType, filename: "shot" }, expires))));
    const shotPrompt: Prompt = [
      prompt[0]!,
      { role: "assistant", content: [{ type: "tool-call", toolName: "snapshot", toolCallId: "shots", input: {} }] },
      { role: "tool", content: [{ type: "tool-result", toolName: "snapshot", toolCallId: "shots", output: { type: "content", value: shots } }] },
    ];
    const hydrated = async (provider: string, modelId: string) => {
      const route = new MockLanguageModelV4({ provider, modelId, doGenerate: async () => { throw error; } });
      await expect(activity.run(async () => await wrapLanguageModel({ model: route, middleware }).doGenerate({ prompt: shotPrompt }))).rejects.toBe(error);
      return route.doGenerateCalls[0]!.prompt.slice(2);
    };
    expect(await hydrated("chatgpt.responses", "gpt-6.2-sol")).toMatchObject([{ role: "tool", content: [{ output: { type: "content", value: [
      { type: "file", mediaType: "image/jpeg" },
      { type: "text", text: expect.stringContaining("(image/gif) is unavailable") },
      { type: "text", text: expect.stringContaining("(image/webp) is unavailable") },
    ] } }] }]);
    expect(await hydrated("gateway", "openai/gpt-6.2-sol")).toMatchObject([
      { role: "tool", content: [{ output: { type: "text", value: expect.stringContaining("(image/gif) is unavailable") } }] },
      { role: "user", content: [{ type: "text" }, { type: "file", mediaType: "image/jpeg" }, { type: "file", mediaType: "image/webp" }] },
    ]);

    const rejectedSearch = Object.assign(new Error("Web search is not supported for this request"), {
      requestBodyValues: { inlineData: png },
    });
    const searchModel = new MockLanguageModelV4({
      provider: "anthropic.messages",
      modelId: "claude-sonnet-4-6",
      doStream: async ({ tools }) => ({ stream: convertArrayToReadableStream<Part>(
        tools?.length ? [{ type: "error", error: rejectedSearch }] : [{ type: "stream-start", warnings: [] }],
      ) }),
    });
    const withSearch = wrapLanguageModel({ model: searchModel, middleware: [providerToolMiddleware(), middleware] });
    const searchOptions = {
      prompt,
      tools: [{ type: "provider" as const, name: "web_search", id: WEB_SEARCH_TOOL_ID as typeof WEB_SEARCH_TOOL_ID, args: { provider: "native" } }],
    };
    const args = { modelId: "mock", options: searchOptions, streamingTopic: "model" };
    let heartbeatDetails: unknown;
    const first = setupModelActivity(withSearch, activity.context.info);
    first.environment.on("heartbeat", (value) => { heartbeatDetails = value; });
    await expect(first.environment.run(first.activities.invokeModelStreaming, args))
      .rejects.toMatchObject({ type: "ProviderWebSearchRejected", nonRetryable: false });
    const retry = setupModelActivity(withSearch, { ...activity.context.info, attempt: 2, heartbeatDetails });
    await expect(retry.environment.run(retry.activities.invokeModelStreaming, args))
      .rejects.toMatchObject({ type: "EmptyModelResponse" });
    expect(searchModel.doStreamCalls).toHaveLength(2);
    expect(searchModel.doStreamCalls[0]?.tools).toHaveLength(1);
    expect(searchModel.doStreamCalls[1]?.tools).toEqual([]);

    const largePdf = await storeToolArtifact(store, scope, Buffer.concat([
      Buffer.from("%PDF-1.4\n" + "/Type /Page ".repeat(40)), Buffer.alloc(20 * 1024 * 1024 - 489),
    ]), { kind: "media", mediaType: "application/pdf", filename: "long.pdf" }, expires);
    const repeatedPdf = ref(largePdf);
    const pdfPrompt: Prompt = [{ role: "user", content: [repeatedPdf, repeatedPdf, repeatedPdf] }];
    await expect(activity.run(async () => await wrapped.doGenerate({ prompt: pdfPrompt }))).rejects.toBe(error);
    const selected = mock.doGenerateCalls.at(-1)?.prompt[0];
    expect(selected?.content).toMatchObject([
      { type: "text", text: expect.stringContaining("exceeded the model's media budget") },
      { type: "file", filename: "long.pdf" },
      { type: "file", filename: "long.pdf" },
    ]);

    const userPhoto = { type: "file" as const, data: { type: "data" as const, data: bytes }, mediaType: "image/png" };
    const manyImages = (count: number, withUserPhotos: boolean): Prompt => [
      { role: "user", content: [{ type: "text", text: "Inspect." }, ...(withUserPhotos ? [userPhoto, userPhoto] : [])] },
      { role: "assistant", content: [{ type: "tool-call", toolName: "snapshot", toolCallId: "many", input: {} }] },
      { role: "tool", content: [{ type: "tool-result", toolName: "snapshot", toolCallId: "many",
        output: { type: "content", value: [ref(pdf), ...Array.from({ length: count }, () => ref(image))] } }] },
    ];
    const runBudget = async (provider: string, modelId: string, candidate: Prompt) => {
      const route = new MockLanguageModelV4({ provider, modelId, doGenerate: async () => { throw error; } });
      await expect(activity.run(async () => await wrapLanguageModel({ model: route, middleware }).doGenerate({ prompt: candidate }))).rejects.toBe(error);
      return route.doGenerateCalls[0]!.prompt;
    };
    const haikuOut = await runBudget("anthropic.messages", "claude-haiku-4-5", manyImages(100, true));
    const haikuTool = haikuOut[2]!;
    const haikuParts = haikuTool.role === "tool" && haikuTool.content[0]?.type === "tool-result" && haikuTool.content[0].output.type === "content"
      ? haikuTool.content[0].output.value : [];
    expect(haikuParts[0]).toMatchObject({ type: "file", mediaType: "application/pdf" });
    expect(haikuParts.slice(1, 3)).toMatchObject([
      { type: "text", text: expect.stringContaining("exceeded the model's media budget") },
      { type: "text", text: expect.stringContaining("exceeded the model's media budget") },
    ]);
    expect(haikuParts.slice(3).every((part) => part.type === "file" && part.mediaType === "image/png")).toBe(true);
    expect(haikuParts.slice(3)).toHaveLength(98);

    const gatewayHaiku = await runBudget("gateway", "anthropic/claude-haiku-4-5", manyImages(100, true));
    const gatewayFiles = gatewayHaiku.at(-1);
    expect(gatewayFiles?.role).toBe("user");
    expect(gatewayFiles?.role === "user" ? gatewayFiles.content.filter((part) => part.type === "file") : []).toHaveLength(99);

    const sonnet1M = await runBudget("anthropic.messages", "claude-sonnet-4-6", manyImages(105, false));
    const sonnetTool = sonnet1M[2]!;
    const sonnetParts = sonnetTool.role === "tool" && sonnetTool.content[0]?.type === "tool-result" && sonnetTool.content[0].output.type === "content"
      ? sonnetTool.content[0].output.value : [];
    expect(sonnetParts.filter((part) => part.type === "file")).toHaveLength(106);

    const warnings: Array<{ message: string; meta?: Record<string, unknown> }> = [];
    const loggingActivity = new MockActivityEnvironment(
      { namespace: "default", workflowExecution: { workflowId, runId: "test" } },
      {
        logger: Object.assign(new DefaultLogger("ERROR"), {
          warn(message: string, meta?: Record<string, unknown>) {
            warnings.push({ message, meta });
          },
        }),
        client,
      },
    );
    await store.lease(scope, Date.now() - 1, "close");
    body = undefined;
    await expect(
      loggingActivity.run(async () => await wrapLanguageModel({ model: anthropic("claude-sonnet-4-6"), middleware }).doGenerate({ prompt }))
    ).rejects.toMatchObject({ statusCode: 400 });
    const expired = body!;
    const json = JSON.stringify(expired);
    expect(json).toContain("missing or has expired");
    expect(json).not.toContain(png);
    expect(warnings).toEqual(expect.arrayContaining([
      expect.objectContaining({
        message: expect.stringContaining("share one ToolArtifactStore"),
        meta: expect.objectContaining({ reason: "missing-or-expired", workflowId, runId: "test" }),
      }),
    ]));
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

type Part = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>["stream"] extends ReadableStream<infer P> ? P : never;

test("binary read_file stays out of Temporal, hydrates after compaction and continue-as-new, and clears", async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  const root = copyFixture("sandbox");
  const dir = path.join(root, "agents/coder/agent");
  writeFileSync(path.join(dir, "agent.ts"), 'import { defineAgent } from "@nautilusengineering/teve"; export default defineAgent({ model: "claude-sonnet-4-6", compaction: { contextWindow: 12000, threshold: 0.5 } });');
  writeFileSync(path.join(dir, "tools/read_file.ts"), 'export { readFile as default } from "@nautilusengineering/teve/tools/read_file";');
  writeFileSync(path.join(dir, "sandbox/workspace/a.png"), bytes);
  const photos = Array.from({ length: 20 }, (_, index) => `photo-${index}.png`);
  for (const photo of photos) writeFileSync(path.join(dir, "sandbox/workspace", photo), bytes);
  cpSync(path.join(root, "agents", "coder"), path.join(root, "agents", "dynamic"), { recursive: true });
  const dynamic = path.join(root, "agents", "dynamic", "agent");
  writeFileSync(path.join(dynamic, "agent.ts"), `
    export default {
      model: "claude-sonnet-4-6", dynamicDefinitions: "step",
      prepareStep({ stepNumber }) {
        return { activeTools: stepNumber === 0 ? ["read_file"] : ["web_search", "followup"] };
      }
    };
  `);
  writeFileSync(path.join(dynamic, "tools", "web_search.ts"), `
    import { webSearch } from "@nautilusengineering/teve/tools/web_search";
    export default webSearch({ provider: "native" });
  `);
  writeFileSync(path.join(dynamic, "tools", "followup.ts"), `
    import { defineDynamic, defineTool } from "@nautilusengineering/teve";
    export default defineDynamic(({ stepNumber }) => stepNumber === 0 ? null : defineTool({
      description: "Only available on the second step.", inputSchema: { type: "object" }, execute: () => "follow-up",
    }));
  `);
  const store = localToolArtifactStore(path.join(root, "artifacts"));
  const reads = vi.spyOn(store, "read");
  const releases = vi.spyOn(store, "releaseMedia");
  const providerError = ApplicationFailure.nonRetryable("Combined request was refused by the provider.", "CombinedProviderRefusal");
  const usage = {
    inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  };
  const model = new MockLanguageModelV4({
    provider: "anthropic.messages",
    modelId: "claude-sonnet-4-6",
    async doGenerate(options) {
      expect(JSON.stringify(options.prompt)).not.toContain(png);
      return { content: [{ type: "text", text: "checkpoint" }], finishReason: { unified: "stop", raw: undefined }, usage, warnings: [] };
    },
    async doStream({ prompt, tools }) {
      const last = prompt.at(-1);
      const combined = prompt.some((message) => message.role === "user" &&
        message.content.some((part) => part.type === "text" && part.text === "test media with search"));
      const firstCombinedStep = combined && last?.role === "user";
      if (combined && !firstCombinedStep) {
        return { stream: convertArrayToReadableStream<Part>([{ type: "error", error: providerError }]) };
      }
      const request = last?.role === "user" && last.content.find((part) => part.type === "text" && part.text.startsWith("read file"));
      const filePath = firstCombinedStep ? "a.png" : request && request.type === "text" ? request.text.slice("read file".length).trim() || "a.png" : undefined;
      const body: Part[] = filePath ? [
        { type: "tool-call", toolName: "read_file", toolCallId: "image-call", input: JSON.stringify({ filePath }) },
      ] : [
        { type: "text-start", id: "answer" }, { type: "text-delta", id: "answer", delta: "done" }, { type: "text-end", id: "answer" },
      ];
      return {
        ...(JSON.stringify(prompt).includes('"type":"file"') && { request: { body: png } }),
        stream: convertArrayToReadableStream([
        { type: "stream-start", warnings: [] }, ...body,
        { type: "finish", finishReason: { unified: filePath ? "tool-calls" : "stop", raw: undefined },
          usage: { ...usage, inputTokens: { ...usage.inputTokens, total: Math.ceil(JSON.stringify([prompt, tools]).length / 4) } } },
      ]) };
    },
  });
  const cli = temporalCliPath()!;
  const environment = await TestWorkflowEnvironment.createLocal({
    server: { executable: { type: "existing-path", path: cli }, extraArgs: ["--dynamic-config-value", "limit.historyCount.suggestContinueAsNew=110"] },
  });
  try {
    const registry = new AgentRegistry(root);
    expect(await registry.load()).toEqual([]);
    const worker = await createTeveWorker({
      root, registry, connection: environment.nativeConnection, toolArtifacts: { store, project: "media" },
      provider: new MockProviderV4({ languageModels: { [model.modelId]: model } }),
    });
    const client = environment.client;
    await worker.runUntil(async () => {
      const ref = { agent: "coder", session: "t8-media-replay" };
      const workflowId = sessionWorkflowId(ref);
      const started = await client.workflow.start(SESSION_WORKFLOW, { workflowId, taskQueue: DEFAULT_TASK_QUEUE, args: [{ agent: ref.agent }] });
      const first = client.workflow.getHandle(workflowId, started.firstExecutionRunId);
      const turn = async (text: string) => {
        const events = [];
        for await (const event of sendMessage(client, { ...ref, text })) events.push(event);
        expect(JSON.stringify(events)).not.toContain(png);
        return events;
      };
      const firstTurn = await turn("read file");
      const output = firstTurn.find((event) => event.type === "tool.result")?.output;
      expect(output).toMatchObject({ type: "tool-artifact-result", attachments: [{ mediaType: "image/png", filename: "a.png" }] });
      const lastPrompt = () => model.doStreamCalls.at(-1)?.prompt;
      const image = { type: "file", mediaType: "image/png", data: { type: "data", data: new Uint8Array(bytes) } };
      expect(lastPrompt()).toContainEqual(expect.objectContaining({
        role: "tool", content: [expect.objectContaining({ output: { type: "content", value: expect.arrayContaining([expect.objectContaining(image)]) } })],
      }));
      expect(JSON.stringify(await getMessages(client, ref))).toContain('"teve"');
      expect(JSON.stringify(await getMessages(client, ref))).not.toContain(png);
      let compacted = false;
      for (let i = 0; i < 8 && !compacted; i++) {
        const events = await turn(`extra ${i} ${"a".repeat(4000)}`);
        compacted = events.some((event) => event.type === "context.settled" && event.outcome === "completed");
      }
      expect(compacted).toBe(true);
      const nextRun = async () => (await first.fetchHistory()).events?.at(-1)?.workflowExecutionContinuedAsNewEventAttributes?.newExecutionRunId;
      await expect.poll(nextRun).toBeTruthy();
      const next = client.workflow.getHandle(workflowId, (await nextRun()) ?? undefined);
      const messages = await getMessages(client, ref);
      expect(JSON.stringify(messages)).toContain('"teve"');
      await turn("after continue");
      expect(JSON.stringify(lastPrompt())).toContain('"type":"file"');
      await clearSession(client, ref);
      await expect.poll(() => releases.mock.calls.length).toBe(1);
      const [storageScope, [originalHandle]] = releases.mock.calls[0]!;
      expect(await store.read(storageScope, originalHandle!)).toBeDefined();
      await turn("after clear");
      expect(JSON.stringify(lastPrompt())).not.toContain('"type":"file"');
      const before = model.doStreamCalls.length;
      reads.mockClear();
      const combined = [];
      for await (const event of sendMessage(client, { agent: "dynamic", session: "media-search", text: "test media with search" })) {
        combined.push(event);
      }
      expect(combined.at(-1)).toMatchObject({ type: "turn.error", message: providerError.message });
      const requests = model.doStreamCalls.slice(before);
      expect(requests).toHaveLength(2);
      expect(requests[0]?.tools?.map(({ name }) => name)).toEqual(["read_file"]);
      expect(requests[1]?.tools).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: "provider", name: "web_search", id: "anthropic.web_search_20250305" }),
        expect.objectContaining({ type: "function", name: "followup" }),
      ]));
      expect(requests[1]?.tools).toHaveLength(2);
      expect(requests[1]?.prompt).toContainEqual(expect.objectContaining({
        role: "tool", content: [expect.objectContaining({ output: {
          type: "content", value: expect.arrayContaining([expect.objectContaining(image)]),
        } })],
      }));
      expect(reads).toHaveBeenCalledTimes(1);

      for (const [index, handle] of [first, next].entries()) {
        const history = await handle.fetchHistory();
        const scan = (value: unknown): void => {
          if (value instanceof Uint8Array) expect(Buffer.from(value).toString("utf8")).not.toContain(png);
          else if (value && typeof value === "object") Object.values(value).forEach(scan);
        };
        scan(history);
        if (process.env.TEVE_RECORD_MEDIA_HISTORY === "1") {
          writeFileSync(new URL(`./fixtures/histories/t8-with-media-${index + 1}.json`, import.meta.url), historyToJSON(history));
        }
      }
      const readPhoto = async (photo: string) => {
        const events = await turn("read file " + photo);
        expect(events.find((event) => event.type === "tool.result")?.output).toMatchObject({
          attachments: [{ filename: photo }],
        });
      };
      for (const photo of photos.slice(0, 16)) await readPhoto(photo);
      for (let i = 0; i < 10 && releases.mock.calls.length === 1; i++) await turn(`compact ${i} ${"a".repeat(4000)}`);
      await expect.poll(() => releases.mock.calls.length).toBeGreaterThan(1);
      const dropped = releases.mock.calls.slice(1).flatMap(([, handles]) => handles);
      expect(dropped.length).toBeGreaterThan(0);
      const conversation = JSON.stringify(await getMessages(client, ref));
      for (const handle of dropped) expect(conversation).not.toContain(handle);
      for (const photo of photos.slice(16)) await readPhoto(photo);
    });
  } finally {
    await environment.teardown();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 180_000);

test("a session keeps more than 16 tool files in the model's view under the byte cap, and compaction frees them", async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  const root = copyFixture("sandbox");
  const dir = path.join(root, "agents/coder/agent");
  writeFileSync(path.join(dir, "agent.ts"), 'import { defineAgent } from "@nautilusengineering/teve"; export default defineAgent({ model: "claude-sonnet-4-6", compaction: { contextWindow: 100000, threshold: 0.5 } });');
  writeFileSync(path.join(dir, "tools/read_file.ts"), 'export { readFile as default } from "@nautilusengineering/teve/tools/read_file";');
  const photos = Array.from({ length: 20 }, (_, index) => `photo-${index}.png`);
  for (const photo of photos) writeFileSync(path.join(dir, "sandbox/workspace", photo), bytes);
  const store = localToolArtifactStore(path.join(root, "artifacts"));
  const releases = vi.spyOn(store, "releaseMedia");
  const usage = (prompt: unknown) => {
    const total = Math.ceil(JSON.stringify(prompt).length / 4);
    return { inputTokens: { total, noCache: total, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
  };
  const model = new MockLanguageModelV4({
    provider: "anthropic.messages",
    modelId: "claude-sonnet-4-6",
    doGenerate: async ({ prompt }) =>
      ({ content: [{ type: "text", text: "checkpoint" }], finishReason: { unified: "stop", raw: undefined }, usage: usage(prompt), warnings: [] }),
    async doStream({ prompt }) {
      const last = prompt.at(-1);
      const reads = last?.role === "user" && last.content.some((part) => part.type === "text" && part.text === "read the photos");
      const body: Part[] = reads
        ? photos.map((filePath, index) => ({ type: "tool-call", toolName: "read_file", toolCallId: `read-${index}`, input: JSON.stringify({ filePath }) }))
        : [{ type: "text-start", id: "answer" }, { type: "text-delta", id: "answer", delta: "done" }, { type: "text-end", id: "answer" }];
      return { stream: convertArrayToReadableStream<Part>([
        { type: "stream-start", warnings: [] }, ...body,
        { type: "finish", finishReason: { unified: reads ? "tool-calls" : "stop", raw: undefined }, usage: usage(prompt) },
      ]) };
    },
  });
  const environment = await TestWorkflowEnvironment.createLocal({ server: { executable: { type: "existing-path", path: temporalCliPath()! } } });
  try {
    const registry = new AgentRegistry(root);
    expect(await registry.load()).toEqual([]);
    const worker = await createTeveWorker({
      root, registry, connection: environment.nativeConnection, toolArtifacts: { store, project: "media" },
      provider: new MockProviderV4({ languageModels: { [model.modelId]: model } }),
    });
    const { client } = environment;
    await worker.runUntil(async () => {
      const ref = { agent: "coder", session: "more-than-sixteen" };
      const turn = async (text: string) => {
        const events = [];
        for await (const event of sendMessage(client, { ...ref, text })) events.push(event);
        return events;
      };
      const filesIn = (value: unknown): number =>
        Array.isArray(value) ? value.reduce((sum: number, item) => sum + filesIn(item), 0)
          : value !== null && typeof value === "object" && !(value instanceof Uint8Array)
            ? ((value as { type?: unknown }).type === "file" ? 1 : 0) + filesIn(Object.values(value))
            : 0;

      const read = await turn("read the photos");
      const stored = read.flatMap((event) => (event.type === "tool.result" ? [event.output] : []));
      expect(stored).toHaveLength(20);
      for (const output of stored) expect(output).toMatchObject({ type: "tool-artifact-result", attachments: [{ mediaType: "image/png" }] });
      expect(JSON.stringify(read)).not.toContain("could not be stored");
      expect(read.some((event) => event.type === "context.started")).toBe(false);
      expect(filesIn(model.doStreamCalls.at(-1)?.prompt)).toBe(20);

      let compacted = false;
      for (let i = 0; i < 8 && !compacted; i++) {
        const events = await turn(`extra ${i} ${"a".repeat(50_000)}`);
        compacted = events.some((event) => event.type === "context.settled" && event.outcome === "completed");
      }
      expect(compacted).toBe(true);
      await expect.poll(() => releases.mock.calls.length).toBeGreaterThan(0);
      const freed = releases.mock.calls.flatMap(([, handles]) => handles);
      expect(freed.length).toBeGreaterThanOrEqual(12);
      const conversation = JSON.stringify(await getMessages(client, ref));
      for (const handle of freed) expect(conversation).not.toContain(handle);
    });
  } finally {
    await environment.teardown();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

test("automatic read_file without defaultTools returns images with toolArtifacts and metadata without it", async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  const root = copyFixture("sandbox");
  const dir = path.join(root, "agents/coder/agent");
  writeFileSync(path.join(dir, "agent.ts"), 'import { defineAgent } from "@nautilusengineering/teve"; export default defineAgent({ model: "claude-sonnet-4-6" });');
  writeFileSync(path.join(dir, "sandbox/workspace/auto.png"), bytes);
  const store = localToolArtifactStore(path.join(root, "artifacts"));
  const usage = {
    inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  };
  const makeModel = () => new MockLanguageModelV4({
    provider: "anthropic.messages",
    modelId: "claude-sonnet-4-6",
    async doStream({ prompt }) {
      const last = prompt.at(-1);
      const read = last?.role === "user";
      const body: Part[] = read
        ? [{ type: "tool-call", toolName: "read_file", toolCallId: "auto-read", input: JSON.stringify({ filePath: "auto.png" }) }]
        : [{ type: "text-start", id: "answer" }, { type: "text-delta", id: "answer", delta: "done" }, { type: "text-end", id: "answer" }];
      return {
        stream: convertArrayToReadableStream<Part>([
          { type: "stream-start", warnings: [] },
          ...body,
          { type: "finish", finishReason: { unified: read ? "tool-calls" : "stop", raw: undefined }, usage },
        ]),
      };
    },
  });
  const environment = await TestWorkflowEnvironment.createLocal({
    server: { executable: { type: "existing-path", path: temporalCliPath()! } },
  });
  try {
    const registry = new AgentRegistry(root);
    expect(await registry.load()).toEqual([]);
    const withStoreModel = makeModel();
    const withStoreWorker = await createTeveWorker({
      root, registry, connection: environment.nativeConnection, taskQueue: "auto-read-with-store",
      toolArtifacts: { store, project: "auto-media" },
      provider: new MockProviderV4({ languageModels: { [withStoreModel.modelId]: withStoreModel } }),
    });
    await withStoreWorker.runUntil(async () => {
      const events = [];
      for await (const event of sendMessage(environment.client, {
        agent: "coder", session: "auto-with-store", taskQueue: "auto-read-with-store", text: "read auto.png",
      })) {
        events.push(event);
      }
      expect(JSON.stringify(events)).not.toContain(png);
      expect(events.find((event) => event.type === "tool.result")?.output).toMatchObject({
        type: "tool-artifact-result",
        attachments: [{ mediaType: "image/png", filename: "auto.png" }],
      });
      const image = { type: "file", mediaType: "image/png", data: { type: "data", data: new Uint8Array(bytes) } };
      expect(withStoreModel.doStreamCalls.at(-1)?.prompt).toContainEqual(expect.objectContaining({
        role: "tool",
        content: [expect.objectContaining({ output: { type: "content", value: expect.arrayContaining([expect.objectContaining(image)]) } })],
      }));
    });

    const withoutStoreModel = makeModel();
    const withoutStoreWorker = await createTeveWorker({
      root, registry, connection: environment.nativeConnection, taskQueue: "auto-read-without-store",
      provider: new MockProviderV4({ languageModels: { [withoutStoreModel.modelId]: withoutStoreModel } }),
    });
    await withoutStoreWorker.runUntil(async () => {
      const events = [];
      for await (const event of sendMessage(environment.client, {
        agent: "coder", session: "auto-without-store", taskQueue: "auto-read-without-store", text: "read auto.png",
      })) {
        events.push(event);
      }
      const result = events.find((event) => event.type === "tool.result");
      expect(result?.output).toMatchObject({
        path: "/workspace/auto.png",
        file: { mediaType: "image/png", size: bytes.byteLength },
      });
      const prompt = withoutStoreModel.doStreamCalls.at(-1)?.prompt;
      expect(prompt).toContainEqual(expect.objectContaining({
        role: "tool",
        content: [expect.objectContaining({
          output: { type: "text", value: expect.stringContaining("Image /workspace/auto.png (image/png") },
        })],
      }));
      expect(JSON.stringify(prompt)).not.toContain("teve cannot show this file's content to the model.");
    });
  } finally {
    await environment.teardown();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
