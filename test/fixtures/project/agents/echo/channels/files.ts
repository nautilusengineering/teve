import { defineChannel } from "@nautilusengineering/teve/channels";

const FILES = Symbol.for("teve.test.platform-files");
const files: Map<string, Uint8Array> = ((globalThis as typeof globalThis & { [FILES]?: Map<string, Uint8Array> })[
  FILES
] ??= new Map());

export default defineChannel({
  routes: [],
  async fetchFile(url) {
    const bytes = files.get(url);
    return bytes === undefined ? null : { bytes: Buffer.from(bytes) };
  },
});
