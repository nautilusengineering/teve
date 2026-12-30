import { releaseToolArtifactMedia, readToolArtifact, storeToolArtifact } from "../tool-artifacts.js";
import { artifactLabel, claudeImageMarker, parseClaudeImageMarker, toolMediaHandle } from "../tool-media-ref.js";
export const IMAGE = /^image\/(png|jpeg|gif|webp)$/;
const base64Image = (block) => {
    if (block.type !== "image" || typeof block.source !== "object" || block.source === null)
        return undefined;
    const source = block.source;
    return source.type === "base64" && typeof source.data === "string" && typeof source.media_type === "string"
        ? { data: source.data, mediaType: source.media_type }
        : undefined;
};
const markedImage = (block) => block.type === "text" && typeof block.text === "string" ? parseClaudeImageMarker(block.text) : undefined;
function blocksWith(value, matches) {
    if (Array.isArray(value))
        return value.flatMap((item) => blocksWith(item, matches));
    if (typeof value !== "object" || value === null)
        return [];
    return matches(value) ? [value] : Object.values(value).flatMap((item) => blocksWith(item, matches));
}
async function replaceBlocks(line, matches, replacement) {
    if (line.type !== "user" || blocksWith([line.message, line.toolUseResult], matches).length === 0)
        return line;
    const copy = structuredClone(line);
    await Promise.all(blocksWith([copy.message, copy.toolUseResult], matches).map(async (block) => {
        const next = await replacement(block);
        for (const key of Object.keys(block))
            delete block[key];
        Object.assign(block, next);
    }));
    return copy;
}
const text = (value) => ({ type: "text", text: value });
export class ClaudeMedia {
    target;
    warn;
    stored = new Map();
    loaded = new Map();
    constructor(target, warn = () => undefined) {
        this.target = target;
        this.warn = warn;
    }
    async release(parts) {
        const handles = (parts ?? []).flatMap((part) => toolMediaHandle(part) ?? []);
        if (this.target === undefined || handles.length === 0)
            return;
        await releaseToolArtifactMedia(this.target, handles).catch((error) => {
            this.warn("teve could not release the files of a tool result", error);
        });
    }
    async toolContent(parts) {
        return await Promise.all(parts.map(async (part) => {
            if (part.type === "text")
                return part;
            if (!IMAGE.test(part.mediaType)) {
                return text(`${artifactLabel(part)} did not reach you: Claude Code reads only PNG, JPEG, GIF, and WebP files from a tool. Extract its text or convert it to images.`);
            }
            const found = await this.read(toolMediaHandle(part) ?? "", part.mediaType);
            return found === undefined
                ? text(`${artifactLabel(part)} is unavailable on this worker. Call the tool again.`)
                : { type: "image", data: Buffer.from(found.bytes).toString("base64"), mimeType: part.mediaType };
        }));
    }
    async dehydrate(line) {
        return await replaceBlocks(line, (block) => base64Image(block) !== undefined, async (block) => {
            const { data, mediaType } = base64Image(block);
            let marker = this.stored.get(data);
            if (marker === undefined) {
                marker = this.store(data, mediaType);
                this.stored.set(data, marker);
            }
            return text(await marker);
        });
    }
    async hydrate(line) {
        return await replaceBlocks(line, (block) => markedImage(block) !== undefined, async (block) => {
            const { handle, mediaType } = markedImage(block);
            let image = this.loaded.get(handle);
            if (image === undefined) {
                image = this.read(handle, mediaType).then((found) => found === undefined
                    ? text("The image from this tool is no longer available. Call the tool again to see it.")
                    : { type: "image", source: { type: "base64", data: Buffer.from(found.bytes).toString("base64"), media_type: mediaType } });
                this.loaded.set(handle, image);
            }
            return { ...(await image) };
        });
    }
    async store(data, mediaType) {
        try {
            if (this.target === undefined || !IMAGE.test(mediaType))
                throw new Error("The image cannot be stored.");
            const { handle } = await storeToolArtifact(this.target.store, this.target.scope, Buffer.from(data, "base64"), { kind: "media", mediaType, filename: "claude-code-transcript" }, this.target.expiresAt);
            return claudeImageMarker(handle, mediaType);
        }
        catch (error) {
            this.warn("teve could not store an image of a Claude Code transcript", error);
            return "The image from this tool could not be kept for later turns. Call the tool again to see it.";
        }
    }
    async read(handle, mediaType) {
        if (this.target === undefined)
            return undefined;
        try {
            const found = await readToolArtifact(this.target.store, this.target.scope, handle);
            if (found?.descriptor.kind === "media" && found.descriptor.mediaType === mediaType)
                return found;
            throw new Error("The store has no such image.");
        }
        catch (error) {
            this.warn("teve could not load a tool image for Claude Code", error);
            return undefined;
        }
    }
}
