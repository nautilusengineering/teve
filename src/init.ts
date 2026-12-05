import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

// pnpm 12 fails an install that has unapproved install scripts. These packages ship prebuilt binaries.
const PNPM_WORKSPACE = `allowBuilds:
  '@swc/core': false
  esbuild: false
  protobufjs: false
  '@mongodb-js/zstd': false
  node-liblzma: false
`;

const GITIGNORE = ["node_modules", ".teve", ".env", ".env.local", ".env.*", "!.env.example"];

/** The file of the starter agent, which `teve init` writes when the directory has no agent. */
export const STARTER_AGENT = "agent/agent.ts";

const STARTER: Record<string, string> = {
  [STARTER_AGENT]: `import { defineAgent } from "@nautilusengineering/teve";

export default defineAgent({ model: "anthropic/claude-opus-5.5" });
`,
  "agent/instructions.md": `You are a helpful assistant. Answer in a few short sentences.

Use \`get_weather\` when someone asks about the weather. Its data is made up, so say so.
`,
  "agent/tools/get_weather.ts": `import { defineTool } from "@nautilusengineering/teve";
import { z } from "zod";

export default defineTool({
  description: "Get the current weather for a city. The data is made up.",
  inputSchema: z.object({ city: z.string().min(1) }),
  async execute({ city }) {
    return { city, condition: "Sunny", temperatureC: 21 };
  },
});
`,
};

const LOCKFILES: [string, PackageManager][] = [
  ["pnpm-lock.yaml", "pnpm"],
  ["package-lock.json", "npm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
];

/** A package manager that `teve init` can install teve with. */
export type PackageManager = "npm" | "pnpm" | "yarn" | "bun";

const teve = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  name: string;
  version: string;
  dependencies: Record<string, string>;
};

/** The package manager of the project's lockfile, or else the one that ran `teve init`, or else npm. */
export function packageManager(root: string, userAgent = process.env.npm_config_user_agent ?? ""): PackageManager {
  const locked = LOCKFILES.find(([file]) => existsSync(path.join(root, file)));
  if (locked) return locked[1];
  const name = userAgent.split("/", 1)[0];
  return name === "pnpm" || name === "yarn" || name === "bun" ? name : "npm";
}

function packageName(root: string): string {
  const name = path.basename(root).toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[._-]+/, "");
  return name || "agent";
}

/** Writes each project file that `root` lacks, and returns their paths relative to `root`. */
export function scaffold(root: string, manager: PackageManager): string[] {
  mkdirSync(root, { recursive: true });
  const written: string[] = [];
  const write = (name: string, content: string) => {
    const file = path.join(root, name);
    if (existsSync(file)) return;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
    written.push(name);
  };

  const manifest = { name: packageName(root), private: true, type: "module", scripts: { dev: "teve dev", start: "teve start" } };
  write("package.json", `${JSON.stringify(manifest, null, 2)}\n`);
  if (manager === "pnpm") write("pnpm-workspace.yaml", PNPM_WORKSPACE);
  write(".gitignore", `${GITIGNORE.join("\n")}\n`);

  if (!existsSync(path.join(root, "agent")) && !existsSync(path.join(root, "agents"))) {
    write(".env.example", "AI_GATEWAY_API_KEY=\n");
    for (const [name, content] of Object.entries(STARTER)) write(name, content);
  }
  return written;
}

/** Adds teve and Zod to the project in `root`, or installs its packages when it lists both. */
export function installTeve(root: string, manager: PackageManager): void {
  const manifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const has = (name: string) => manifest.dependencies?.[name] !== undefined || manifest.devDependencies?.[name] !== undefined;
  const missing = [
    ...(has(teve.name) ? [] : [`${teve.name}@${teve.version}`]),
    ...(has("zod") ? [] : [`zod@${teve.dependencies.zod}`]),
  ];
  const args = missing.length > 0 ? ["add", ...missing] : ["install"];

  const result = spawnSync(manager, args, { cwd: root, stdio: "inherit" });
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
    throw new Error(`teve init found no \`${manager}\` on your PATH. Install ${manager}, or run \`${manager} ${args.join(" ")}\` in ${root} with another package manager.`);
  }
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`\`${manager} ${args.join(" ")}\` exited with code ${result.status} in ${root}.`);
}
