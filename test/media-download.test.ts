import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { expect, test, vi } from "vitest";
import { defineTool } from "../src/define.js";
import { type ToolArtifactObject } from "../src/tool-artifacts.js";
import { toolOutput, toolOutputPart } from "../src/tools/index.js";
import { downloadToolMedia } from "../src/tools/media-download.js";
import { projectStoredToolResult } from "../src/tools/media-result.js";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  lookup: vi.fn(),
}));

vi.mock("node:https", async (original) => ({
  ...await original<typeof import("node:https")>(), request: mocks.request,
}));
vi.mock("node:dns", async (original) => ({
  ...await original<typeof import("node:dns")>(), lookup: mocks.lookup,
}));

test("HTTPS projection stores a snapshot and blocks private addresses and oversized bodies", async () => {
  const base64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDaQAAAAASUVORK5CYII=";
  const bytes = Buffer.from(base64, "base64");
  const touched: string[] = [];
  mocks.lookup.mockImplementation((hostname, _options, done) => {
    const publicAnswer = { address: "8.8.8.8", family: 4 };
    const privateAnswer = { address: "10.0.0.10", family: 4 };
    const answers = hostname === "mixed.test" ? [publicAnswer, privateAnswer]
      : hostname === "private.test" ? [privateAnswer] : [publicAnswer];
    done(null, answers);
  });
  mocks.request.mockImplementation((url, options, respond) => {
    const request = new EventEmitter();
    return Object.assign(request, {
      end() {
        options.lookup(url.hostname, {}, (error: Error | null, address: string) => {
          if (error) { request.emit("error", error); return; }
          expect(address).toBe("8.8.8.8");
          touched.push(url.pathname);
          const redirect = url.pathname === "/redirect";
          respond(Object.assign(Readable.from(redirect ? [] : [bytes]), {
            statusCode: redirect ? 302 : 200,
            headers: redirect ? { location: "https://private.test/data" } : {},
          }));
        });
        return request;
      },
    });
  });

  const src = "https://public.test/image?signature=ephemeral";
  const objects = new Map<string, ToolArtifactObject>();
  const target = {
    scope: "session", expiresAt: Date.now() + 1_000,
    store: {
      async put(_scope: string, object: ToolArtifactObject) { objects.set(object.descriptor.handle, object); },
      async read(_scope: string, handle: string) { return objects.get(handle); },
      async lease() {},
      async releaseMedia() {},
    },
  };
  const signal = new AbortController().signal;
  const definition = defineTool({
    description: "Read a public image.",
    inputSchema: {},
    execute: () => src,
    toModelOutput: (url) => toolOutput.content([toolOutputPart.fileUrl(url, { mediaType: "image/png" })]),
  });
  const result = await projectStoredToolResult(definition, src, {
    callId: "file", toolName: "file", getSandbox: async () => undefined,
  }, { target, claude: false, signal });
  expect(result.attachments).toHaveLength(1);
  expect((await target.store.read(target.scope, result.attachments![0]!.handle))?.bytes).toEqual(bytes);
  expect(JSON.stringify(result)).not.toContain("signature=ephemeral");
  expect(touched).toEqual(["/image"]);
  await expect(downloadToolMedia("https://public.test/redirect", 512, signal)).rejects.toThrow(/public addresses/);
  await expect(downloadToolMedia("https://mixed.test/data", 512, signal)).rejects.toThrow(/public addresses/);
  await expect(downloadToolMedia("https://127.0.0.1/data", 512, signal)).rejects.toThrow(/public address/);
  await expect(downloadToolMedia("http://public.test/data", 512, signal)).rejects.toThrow(/public HTTPS/);
  await expect(downloadToolMedia("https://public.test:8443/data", 512, signal)).rejects.toThrow(/public HTTPS/);
  expect(touched).toEqual(["/image", "/redirect"]);
  await expect(downloadToolMedia("https://public.test/oversize", 8, signal)).rejects.toThrow(/size limit/);
});
