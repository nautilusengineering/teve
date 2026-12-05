import type { LanguageModelMiddleware } from "ai";
import type { AgentRegistry } from "./loader.js";
import { createLogger } from "./sandbox/shims/logging.js";
import { verifyMediaType } from "./vendor/eve/internal/attachments/media-metadata.js";
import { readMediaMetadata } from "./vendor/eve/internal/attachments/read-media-metadata.js";
import { inlinesSandboxRefAsBytes } from "./vendor/eve/internal/attachments/sandbox-refs.js";
import { type ChannelFile, FILE_REF_PROTOCOL } from "./file-ref.js";

export { channelFileUrl } from "./file-ref.js";

const log = createLogger("files");

const MAY_PASS = /^(image\/|application\/pdf$|application\/octet-stream$)/;
const NOT_PASSED =
  "teve passes a PNG, JPEG, GIF, or WebP image up to 3 MB and a PDF up to 20 MB to the model, and this is neither.";

function parseChannelFile(url: string): ChannelFile | undefined {
  if (!url.startsWith(FILE_REF_PROTOCOL)) return undefined;
  try {
    return JSON.parse(Buffer.from(new URL(url).searchParams.get("p") ?? "", "base64url").toString("utf8")) as ChannelFile;
  } catch {
    return undefined;
  }
}

interface FilePart {
  type: "file";
  data: { type: string; url?: unknown };
  mediaType: string;
  filename?: string;
}

const note = (part: FilePart, reason: string) => ({
  type: "text" as const,
  text: `The file ${part.filename ?? "without a name"} (${part.mediaType}) did not reach you: ${reason}`,
});

const CACHED = 16;
const cache = new Map<string, Promise<{ bytes: Uint8Array; mediaType?: string } | null>>();

export function fileMiddleware(registry: AgentRegistry): LanguageModelMiddleware {
  const read = (file: ChannelFile, key: string) => {
    let reading = cache.get(key);
    if (reading === undefined) {
      reading = (async () => {
        const fetched = await registry.get(file.agent).channels.get(file.channel)?.fetchFile?.(file.url);
        if (fetched === null || fetched === undefined) return null;
        return Buffer.isBuffer(fetched)
          ? { bytes: new Uint8Array(fetched) }
          : { bytes: new Uint8Array(fetched.bytes), ...(fetched.mediaType !== undefined && { mediaType: fetched.mediaType }) };
      })();
      cache.set(key, reading);
      reading.catch(() => cache.delete(key));
      for (const oldest of [...cache.keys()].slice(0, -CACHED)) cache.delete(oldest);
    }
    return reading;
  };

  const resolve = async (part: FilePart) => {
    if (part.data.type !== "url") return part;
    const url = String(part.data.url);
    const file = parseChannelFile(url);
    // Temporal wrote the URL as a string on the way to the activity. A provider expects a URL.
    if (file === undefined) return { ...part, data: { type: "url", url: new URL(url) } };
    if (!MAY_PASS.test(part.mediaType.toLowerCase())) return note(part, NOT_PASSED);
    try {
      const fetched = await read(file, url);
      if (fetched === null) return note(part, "its channel could not find it.");
      // The platform's word for the kind of a file can be wrong. eve reads the kind from the bytes.
      const mediaType = verifyMediaType(fetched.bytes, fetched.mediaType ?? part.mediaType);
      const measured = readMediaMetadata(fetched.bytes, mediaType);
      if (!inlinesSandboxRefAsBytes({ ...measured, path: part.filename ?? "file" })) return note(part, NOT_PASSED);
      return { ...part, mediaType, data: { type: "data", data: fetched.bytes } };
    } catch (error) {
      log.warn("a file of a message could not be read", { error, file: part.filename });
      return note(part, error instanceof Error ? error.message : String(error));
    }
  };

  return {
    specificationVersion: "v4",
    async transformParams({ params }) {
      const prompt = await Promise.all(
        params.prompt.map(async (message) => {
          if (message.role !== "user") return message;
          const content = await Promise.all(
            message.content.map((part) => (part.type === "file" ? resolve(part as FilePart) : part))
          );
          return { ...message, content: content as typeof message.content };
        })
      );
      return { ...params, prompt };
    },
  };
}
