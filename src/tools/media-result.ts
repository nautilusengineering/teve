import type { ToolDefinition } from "../define.js";
import { utf8Length } from "../shared.js";
import { storeToolArtifact, type ToolArtifactStore } from "../tool-artifacts.js";
import { artifactLabel, type ToolArtifact, type ToolMediaPart } from "../tool-media-ref.js";
import type { ToolModelResult, ToolResultViews } from "../types.js";
import { readMediaMetadata } from "../vendor/eve/attachments/read-media-metadata.js";
import { INLINE_IMAGE_MEDIA_TYPES, verifyMediaType } from "../vendor/eve/shared/attachments/media-metadata.js";
import {
  defaultToolModelOutput, type ToolModelOutput, type ToolModelOutputContext,
} from "../vendor/eve/tools/model-output.js";
import { downloadToolMedia } from "./media-download.js";
import { type DeclaredToolFile as FileSource, withDeclaredToolFiles } from "./media-declarations.js";
import { projectToolResult } from "./result.js";

export interface ArtifactTarget {
  store: ToolArtifactStore;
  scope: string;
  expiresAt: number;
}

const UNAVAILABLE = { type: "result-unavailable", reason: "invalid-json", message: "The tool finished, but its client result is unavailable." };
const mediaError = (value: string): ToolModelResult => ({ type: "error-text", value });
const MAX_IMAGE_SIDE_PX = 8_000;
const maxFileBytes = (mediaType: string) => mediaType === "application/pdf" ? 20 * 1024 * 1024 :
  INLINE_IMAGE_MEDIA_TYPES.has(mediaType) ? 3 * 1024 * 1024 : 0;

function stageBytes(source: FileSource, max: number, signal: AbortSignal): Promise<Uint8Array> | Uint8Array {
  if (source.data.type === "url" && typeof source.data.url === "string") return downloadToolMedia(source.data.url, max, signal);
  if (source.data.type !== "data" || typeof source.data.data !== "string") throw new Error("Invalid file data.");
  const data = source.data.data;
  if (data.length > 4 * Math.ceil(max / 3)) throw new Error("The file exceeded its size limit.");
  const bytes = Buffer.from(data, "base64");
  if (bytes.byteLength > max || bytes.byteLength === 0 || bytes.toString("base64") !== data) {
    throw new Error("The file has invalid base64 or exceeded its size limit.");
  }
  return bytes;
}

function redact(output: unknown, declared: FileSource[], attachments: (ToolArtifact | undefined)[]): unknown {
  const strings = new Map<string, ToolArtifact | undefined>();
  for (const [i, part] of declared.entries()) {
    const value = part.data?.type === "data" ? part.data.data : part.data?.type === "url" ? part.data.url : undefined;
    if (typeof value !== "string" || value.length === 0) continue;
    strings.set(value, attachments[i]);
    if (part.data.type === "data" && maxFileBytes(part.mediaType) > 0) {
      strings.set(`data:${part.mediaType};base64,${value}`, attachments[i]);
    } else if (part.data.type === "url" && URL.canParse(value)) {
      strings.set(new URL(value).href, attachments[i]);
    }
  }
  const sanitize = (value: unknown, seen: WeakSet<object>): unknown => {
    if (typeof value === "string") {
      if (strings.has(value)) return strings.get(value) ?? UNAVAILABLE;
      if ([...strings.keys()].some((secret) => value.includes(secret)) ||
        /\bdata:(?:image\/[^,;]+|application\/(?:pdf|octet-stream));base64,/i.test(value)) return UNAVAILABLE;
      return value;
    }
    if (value instanceof URL) return strings.get(value.href) ?? UNAVAILABLE;
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer || value instanceof SharedArrayBuffer) {
      const bytes = ArrayBuffer.isView(value) ? Buffer.from(value.buffer, value.byteOffset, value.byteLength) : Buffer.from(value);
      return bytes.byteLength <= 20 * 1024 * 1024 && strings.size > 0
        ? strings.get(bytes.toString("base64")) ?? UNAVAILABLE
        : UNAVAILABLE;
    }
    if (value instanceof Blob) return UNAVAILABLE;
    if (value === null || typeof value !== "object") return value;
    if (seen.has(value)) throw new Error("Cyclic result.");
    seen.add(value);
    try {
      if (Array.isArray(value)) return value.map((item) => sanitize(item, seen));
      if ("type" in value && value.type === "Buffer" && "data" in value) return UNAVAILABLE;
      if ("type" in value && value.type === "file" && "data" in value && value.data && typeof value.data === "object") {
        const tagged = value.data as Partial<{ type: string; data: unknown; url: unknown }>;
        if (tagged.type === "data" || tagged.type === "url") {
          const raw = tagged.type === "data" ? tagged.data : tagged.url;
          return typeof raw === "string" ? strings.get(raw) ?? UNAVAILABLE : UNAVAILABLE;
        }
      }
      if (value instanceof Date) return value.toJSON();
      // Apply the same redaction to customized JSON output and to property names.
      if ("toJSON" in value && typeof value.toJSON === "function") return sanitize(value.toJSON(), seen);
      return Object.fromEntries(Object.entries(value).map(([key, item], index) => [
        sanitize(key, seen) === key ? key : `unavailable_${index}`, sanitize(item, seen),
      ]));
    } finally {
      seen.delete(value);
    }
  };
  try { return sanitize(output, new WeakSet()); } catch { return UNAVAILABLE; }
}

export async function archiveToolClientResult(output: unknown, target: ArtifactTarget): Promise<ToolArtifact | undefined> {
  try {
    const json = JSON.stringify(output ?? null);
    if (json === undefined) return undefined;
    return await storeToolArtifact(target.store, target.scope, Buffer.from(json), {
      kind: "result", mediaType: "application/json",
    }, target.expiresAt);
  } catch {
    return undefined;
  }
}

export async function projectStoredToolResult(
  definition: Pick<ToolDefinition, "toModelOutput">, output: unknown, context: Omit<ToolModelOutputContext, "defaultModelOutput">,
  options: { target?: ArtifactTarget; signal: AbortSignal; allowProjection?: (value: unknown) => boolean },
): Promise<ToolResultViews> {
  let projected: ToolModelOutput | undefined;
  let failed = false;
  const declared: FileSource[] = [];
  try {
    projected = await withDeclaredToolFiles(declared, () =>
      definition.toModelOutput
        ? definition.toModelOutput(output, { ...context, defaultModelOutput: defaultToolModelOutput })
        : defaultToolModelOutput(output)
    );
    if (options.allowProjection?.(projected) === false) {
      projected = { type: "error-text", value: "The tool finished. Its model output contained a credential." };
    }
  } catch {
    failed = true;
  }
  const parts = projected?.type === "content" && Array.isArray(projected.value) ? projected.value : undefined;
  const files = parts?.filter((part): part is FileSource => part?.type === "file") ?? [];
  const stored: (ToolArtifact | undefined)[] = [];
  const modelParts: ({ type: "text"; text: string } | ToolMediaPart)[] = [];
  const target = options.target;
  for (const source of files.slice(0, 4)) {
    const mediaType = typeof source.mediaType === "string" ? source.mediaType.toLowerCase() : "";
    const filename = typeof source.filename === "string" && !/[\\/:?\x00-\x1f]/.test(source.filename)
      ? source.filename.slice(0, 160) : undefined;
    const label = artifactLabel({ mediaType: maxFileBytes(mediaType) > 0 ? mediaType : "unknown type", filename });
    try {
      if (!target) throw new Error("No artifact store is configured.");
      const limit = maxFileBytes(mediaType);
      if (limit === 0) throw new Error("Unsupported media type.");
      const bytes = await stageBytes(source, limit, options.signal);
      if (verifyMediaType(bytes, mediaType) !== mediaType) throw new Error("Wrong file signature.");
      const { size, width, height, pages } = readMediaMetadata(bytes, mediaType);
      if ((width ?? 0) > MAX_IMAGE_SIDE_PX || (height ?? 0) > MAX_IMAGE_SIDE_PX) {
        throw new Error("The image exceeded its dimension limit.");
      }
      const ref = await storeToolArtifact(target.store, target.scope, bytes, {
        kind: "media", mediaType, ...(filename && { filename }),
      }, target.expiresAt);
      stored.push(ref);
      modelParts.push({
        type: "file",
        data: {
          type: "reference", reference: { teve: ref.handle }, size,
          ...(width !== undefined && { width }), ...(height !== undefined && { height }),
          ...(pages !== undefined && { pages }),
        },
        mediaType,
        ...(filename && { filename }),
      });
    } catch {
      stored.push(undefined);
      modelParts.push({ type: "text", text: `${label} could not be stored. Check the file type, size, URL and session quota.` });
    }
  }
  if (files.length > 4) modelParts.push({ type: "text", text: "The tool returned more than four files. Additional files were omitted." });
  const waiting = declared.filter((part) => !files.includes(part));
  const safe = redact(output, [...waiting, ...files], [...waiting.map(() => undefined), ...stored]);
  const views = await projectToolResult({
    ...definition,
    toModelOutput() {
      if (failed) throw new Error("Projection failed.");
      if (files.length > 0) return { type: "text", value: "" };
      return redact(projected, [], []) as NonNullable<typeof projected>;
    },
  }, safe, context);
  if (parts !== undefined && files.length > 0) {
    let fileIndex = 0;
    const combined = parts.flatMap((part): (ToolMediaPart | { type: "text"; text: string })[] => {
      if (part?.type === "file") {
        const index = fileIndex++;
        return index < modelParts.length ? [modelParts[index]!] : [];
      }
      if (part?.type !== "text" || typeof part.text !== "string") return [];
      const safeText = redact(part.text, files, stored);
      return typeof safeText === "string" ? [{ type: "text", text: safeText }] : [];
    });
    views.modelOutput = !target
      ? mediaError("The tool finished. Tool media requires a worker artifact store.")
      : utf8Length(JSON.stringify(combined)) > 32 * 1024
        ? mediaError("The tool finished. Its model content exceeded 32 KiB.")
        : { type: "content", value: combined };
  }
  const attachments = stored.filter((item) => item !== undefined);
  const client = views.clientOutput;
  const full = target && typeof client === "object" && client !== null && !Array.isArray(client) &&
    "type" in client && client.type === "result-unavailable" && "reason" in client && client.reason === "inline-limit"
    ? await archiveToolClientResult(safe, target) : undefined;
  return {
    ...views,
    ...(attachments.length > 0 && { attachments }),
    ...(full !== undefined && { fullResult: full }),
    ...(target !== undefined && { artifactStorage: true }),
  };
}
