import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { defineSandboxProvider, type SandboxConnection, type SandboxSessionContext } from "@nautilusengineering/teve/sandbox/provider";

export interface SandboxEvent {
  event: "start" | "resume" | "stop" | "idle" | "end";
  session: string;
}

// The agents' bundles and the test each load this file. They share the list through a global symbol.
const EVENTS = Symbol.for("teve.test.sandbox-events");
const globals = globalThis as typeof globalThis & { [EVENTS]?: SandboxEvent[] };

export const sandboxEvents: SandboxEvent[] = (globals[EVENTS] ??= []);

function connect(session: string, dir: string): SandboxConnection {
  return {
    workspaceRoot: dir,
    async spawn() {
      throw new Error("The recording sandbox runs no commands.");
    },
    async readFile(options) {
      return await readFile(options.path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
    },
    async writeFiles(options) {
      for (const file of options.files) {
        await mkdir(path.dirname(file.path), { recursive: true });
        await writeFile(file.path, file.content);
      }
    },
    async removePath(options) {
      await rm(options.path, { force: options.force, recursive: options.recursive });
    },
    async stop() {
      sandboxEvents.push({ event: "stop", session });
    },
  };
}

export const RecordingSandbox = defineSandboxProvider({
  name: "recording",
  environment() {
    const directory = (context: SandboxSessionContext) =>
      path.join(context.storagePath, "recording", context.session.id.replace(/[^\w-]/g, "_"));
    return {
      async prepare() {
        return {};
      },
      async start(context) {
        const dir = directory(context);
        await mkdir(dir, { recursive: true });
        sandboxEvents.push({ event: "start", session: context.session.id });
        return { connection: connect(context.session.id, dir), state: { dir } };
      },
      async resume(context, _artifact, state: { dir: string }) {
        sandboxEvents.push({ event: "resume", session: context.session.id });
        return connect(context.session.id, state.dir);
      },
      async onSessionIdle(context) {
        sandboxEvents.push({ event: "idle", session: context.session.id });
      },
      async onSessionEnd(context, state) {
        sandboxEvents.push({ event: "end", session: context.session.id });
        await rm(state?.dir ?? directory(context), { recursive: true, force: true });
      },
    };
  },
});
