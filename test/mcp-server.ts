import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface McpRequest {
  method: string;
  authorization: string | undefined;
  params?: unknown;
}

export async function startMcpServer(tokens: Set<string>, options?: { pageSize?: number }) {
  const requests: McpRequest[] = [];
  let pageSize = options?.pageSize;
  const tools = [
    {
      name: "list_issues",
      annotations: { readOnlyHint: true },
      description: "Lists the open issues of a team.",
      inputSchema: { type: "object", properties: { team: { type: "string" } }, required: ["team"] },
    },
    {
      name: "create_issue",
      annotations: { readOnlyHint: false, destructiveHint: true },
      description: "Creates an issue.",
      inputSchema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
    },
  ];

  const answer = (
    method: string,
    params: { cursor?: string; name?: string; arguments?: Record<string, unknown> } | undefined
  ) => {
    switch (method) {
      case "initialize":
        return {
          result: {
            protocolVersion: "2025-11-25",
            capabilities: { tools: {} },
            serverInfo: { name: "tracker", version: "1.0.0" },
          },
        };
      case "tools/list": {
        if (pageSize === undefined) return { result: { tools } };
        const offset = params?.cursor === undefined ? 0 : Number(params.cursor);
        const page = tools.slice(offset, offset + pageSize);
        const next = offset + pageSize;
        return { result: next < tools.length ? { tools: page, nextCursor: String(next) } : { tools: page } };
      }
      case "tools/call":
        return params?.name === "list_issues"
          ? { result: { content: [{ type: "text", text: JSON.stringify({ team: params.arguments?.team, issues: ["TEV-1", "TEV-2"] }) }] } }
          : { result: { content: [{ type: "text", text: `Created ${String(params?.arguments?.title)}.` }] } };
      default:
        return { error: { code: -32601, message: `Method not found: ${method}` } };
    }
  };

  const server: Server = createServer(async (incoming, outgoing) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(chunk as Buffer);
    const authorization = incoming.headers.authorization;
    if (incoming.method !== "POST") {
      outgoing.writeHead(405).end();
      return;
    }
    const message = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id?: number; method: string; params?: never };
    requests.push({ method: message.method, authorization, params: message.params });
    if (authorization === undefined || !tokens.has(authorization.replace(/^Bearer /, ""))) {
      outgoing.writeHead(401, { "www-authenticate": "Bearer" }).end();
      return;
    }
    if (message.id === undefined) {
      outgoing.writeHead(202).end();
      return;
    }
    outgoing.writeHead(200, { "content-type": "application/json" });
    outgoing.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, ...answer(message.method, message.params) }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
    requests,
    tools,
    setPageSize(size: number | undefined) {
      pageSize = size;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
