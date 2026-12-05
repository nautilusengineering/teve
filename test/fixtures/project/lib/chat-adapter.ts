import { type Adapter, type AdapterPostableMessage, type ChatInstance, Message, parseMarkdown, type WebhookOptions } from "chat";

export interface PlatformCall {
  method: "postMessage" | "editMessage" | "startTyping" | "postEphemeral";
  threadId: string;
  messageId?: string;
  body?: unknown;
}

export type Inbound =
  | { kind: "message"; thread: string; id: string; text: string; user?: string; files?: InboundFile[] }
  | { kind: "action"; thread: string; messageId: string; actionId: string; value?: string; user?: string };

export interface InboundFile {
  name: string;
  mediaType: string;
  url: string;
}

const FILES = Symbol.for("teve.test.platform-files");
export const platformFiles: Map<string, Uint8Array> = ((
  globalThis as typeof globalThis & { [FILES]?: Map<string, Uint8Array> }
)[FILES] ??= new Map());

const download = async (url: string): Promise<Buffer> => {
  const bytes = platformFiles.get(url);
  if (bytes === undefined) throw new Error("Failed to fetch file: 403 Forbidden");
  return Buffer.from(bytes);
};

const person = (userId = "alice") => ({ fullName: userId, isBot: false, isMe: false, userId, userName: userId });

// The agent's bundle and the test each load this file. They share the calls through a global symbol.
const CALLS = Symbol.for("teve.test.platform-calls");
const globals = globalThis as typeof globalThis & { [CALLS]?: PlatformCall[] };

export const platformCalls: PlatformCall[] = (globals[CALLS] ??= []);

export function createTestAdapter(name = "test") {
  const calls = platformCalls;
  let chat: ChatInstance | undefined;
  let posted = 0;
  const message = (thread: string, id: string, text: string, user?: string, files: InboundFile[] = []) =>
    new Message({
      attachments: files.map((file) => ({
        fetchData: () => download(file.url),
        mimeType: file.mediaType,
        name: file.name,
        type: file.mediaType.startsWith("image/") ? ("image" as const) : ("file" as const),
        url: file.url,
      })),
      author: person(user),
      formatted: parseMarkdown(text),
      id,
      isMention: true,
      metadata: { dateSent: new Date("2026-01-01T00:00:00.000Z"), edited: false },
      raw: { text },
      text,
      threadId: thread,
    });

  const adapter: Adapter = {
    name,
    userName: "teve",
    async initialize(instance) {
      chat = instance;
    },
    async handleWebhook(request: Request, options?: WebhookOptions) {
      const body = (await request.json()) as Inbound;
      if (body.kind === "action") {
        await chat?.processAction(
          {
            actionId: body.actionId,
            adapter,
            messageId: body.messageId,
            raw: body,
            threadId: body.thread,
            user: person(body.user),
            value: body.value,
          },
          options
        );
      } else {
        await chat?.processMessage(
          adapter,
          body.thread,
          message(body.thread, body.id, body.text, body.user, body.files),
          options
        );
      }
      return new Response("ok");
    },
    async postMessage(threadId, body) {
      const id = `posted-${++posted}`;
      calls.push({ method: "postMessage", threadId, messageId: id, body });
      return { id, threadId, raw: body };
    },
    async editMessage(threadId, messageId, body) {
      calls.push({ method: "editMessage", threadId, messageId, body });
      return { id: messageId, threadId, raw: body };
    },
    async startTyping(threadId, status) {
      calls.push({ method: "startTyping", threadId, body: status });
    },
    async postEphemeral(threadId, _userId, body) {
      calls.push({ method: "postEphemeral", threadId, body });
      return null;
    },
    rehydrateAttachment(attachment) {
      const { url } = attachment;
      return url === undefined ? attachment : { ...attachment, fetchData: () => download(url) };
    },
    async addReaction() {},
    async removeReaction() {},
    async deleteMessage() {},
    channelIdFromThreadId: (threadId) => threadId,
    decodeThreadId: (threadId) => ({ threadId }),
    encodeThreadId: (input) => (input as { threadId: string }).threadId,
    isDM: () => false,
    parseMessage: (raw) => message("parsed", "parsed", (raw as { text?: string }).text ?? ""),
    renderFormatted: () => "",
    fetchMessages: async () => ({ messages: [] }),
    fetchThread: async (id) => ({ channelId: id, id, isDM: false, metadata: {} }),
  };

  const textOf = (body: unknown): string | undefined => {
    const posted = body as AdapterPostableMessage;
    if (typeof posted === "string") return posted;
    if (typeof posted === "object" && posted !== null && "markdown" in posted) return posted.markdown as string;
    return undefined;
  };

  return { adapter, calls, textOf };
}
