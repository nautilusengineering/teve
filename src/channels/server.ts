import { createServer, type IncomingMessage, type Server } from "node:http";
import { Readable } from "node:stream";
import { DEVELOPMENT_WORKFLOW_SECRET_ENV } from "../vendor/eve/internal/application/dev-transport.js";
import { stampDevelopmentClientAddress } from "../vendor/eve/internal/http/dev-client-address.js";

export type RequestHandler = (request: Request, info?: { ip?: string | null }) => Promise<Response | undefined>;

/**
 * Reads a request body up to `maxBytes`, checking `content-length` first and cancelling
 * the stream immediately if chunked bytes exceed `maxBytes`. Returns `undefined` when oversized.
 */
export async function readBoundedRequestBytes(request: Pick<Request, "body" | "headers">, maxBytes: number): Promise<Buffer | undefined> {
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const parsed = Number(declared);
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      await request.body?.cancel().catch(() => undefined);
      return undefined;
    }
  }
  if (request.body === null) return Buffer.alloc(0);

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) return Buffer.concat(chunks, bytes);
      bytes += part.value.byteLength;
      if (bytes > maxBytes) {
        void reader.cancel().catch(() => undefined);
        return undefined;
      }
      if (part.value.byteLength > 0) chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
}

function toRequest(incoming: IncomingMessage, signal: AbortSignal): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    for (const entry of Array.isArray(value) ? value : value === undefined ? [] : [value]) headers.append(name, entry);
  }
  // eve's `localDev()` reads the caller's address from two headers. This removes a caller's own copies of
  // them, and `teve dev` sets the secret that signs the real address.
  stampDevelopmentClientAddress(headers, incoming.socket.remoteAddress, process.env[DEVELOPMENT_WORKFLOW_SECRET_ENV]);
  const method = incoming.method ?? "GET";
  const url = `http://${incoming.headers.host ?? "localhost"}${incoming.url ?? "/"}`;
  if (method === "GET" || method === "HEAD") return new Request(url, { method, headers, signal });
  // Cancelling the Web reader must leave the socket open long enough to send the response.
  const body = Readable.toWeb(Readable.from(incoming.iterator({ destroyOnReturn: false })), {
    strategy: { highWaterMark: 0 },
  });
  const init: RequestInit & { duplex: "half" } = {
    method,
    headers,
    body: body as RequestInit["body"],
    duplex: "half",
    signal,
  };
  return new Request(url, init);
}

/** Streams channel responses and cancels them on disconnect. Omitting the host binds all interfaces. */
export function serveChannels(handler: RequestHandler, port: number, host?: string): Promise<Server> {
  const server = createServer(async (incoming, outgoing) => {
    const gone = new AbortController();
    outgoing.once("close", () => gone.abort());
    try {
      const response =
        (await handler(toRequest(incoming, gone.signal), { ip: incoming.socket.remoteAddress ?? null })) ??
        new Response("Not found", { status: 404 });
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body !== null) {
        const reader = response.body.getReader();
        gone.signal.addEventListener("abort", () => void reader.cancel().catch(() => undefined), { once: true });
        for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) outgoing.write(chunk.value);
      }
      outgoing.end();
    } catch (error) {
      console.error("[teve] Unhandled channel server error:", error);
      if (!outgoing.headersSent) outgoing.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      outgoing.end("Internal server error");
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve(server));
  });
}
