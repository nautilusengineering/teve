import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const DAEMON_NAME = "teve";
export const DOCKERFILE = "Dockerfile.teve";

const DOCKERIGNORE = ["node_modules", ".teve", ".vercel", ".git", ".env*"];

function dockerfile(root: string): string {
  const usesPnpm = existsSync(path.join(root, "pnpm-lock.yaml"));
  const manifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { packageManager?: string };
  const install = usesPnpm
    ?
      [manifest.packageManager ? "RUN corepack enable" : "RUN npm install --global pnpm", "COPY . .", "RUN pnpm install --frozen-lockfile"]
    : ["COPY . .", existsSync(path.join(root, "package-lock.json")) ? "RUN npm ci" : "RUN npm install"];
  return [
    "# Written by `teve deploy`. teve does not overwrite this file, so you can change it.",
    "FROM node:24-slim",
    // The slim image has no system certificates. The Temporal client reads them to verify the server over TLS.
    "RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*",
    "WORKDIR /app",
    ...install,
    // The binary runs as the container's main process, so it receives the SIGTERM that stops the worker.
    'CMD ["node_modules/.bin/teve", "start"]',
    "",
  ].join("\n");
}

export function prepareDeploy(root: string): string[] {
  if (!existsSync(path.join(root, "package.json"))) {
    throw new Error("teve deploy needs a package.json that lists teve as a dependency.");
  }
  const other = ["vercel.toml", "vercel.ts"].find((name) => existsSync(path.join(root, name)));
  if (other !== undefined) {
    throw new Error(
      `teve deploy writes vercel.json, and this project has ${other}. Add a daemon named "${DAEMON_NAME}" to ${other} with root ".", entrypoint "${DOCKERFILE}", and instances, then run \`vercel deploy --prod\`.`
    );
  }

  const written: string[] = [];
  const write = (name: string, content: string) => {
    writeFileSync(path.join(root, name), content);
    written.push(name);
  };

  if (!existsSync(path.join(root, DOCKERFILE))) write(DOCKERFILE, dockerfile(root));
  if (!existsSync(path.join(root, ".dockerignore"))) write(".dockerignore", `${DOCKERIGNORE.join("\n")}\n`);

  const file = path.join(root, "vercel.json");
  const config = (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { $schema: "https://openapi.vercel.sh/vercel.json" }) as {
    daemons?: Record<string, unknown>;
  };
  if (config.daemons?.[DAEMON_NAME] === undefined) {
    config.daemons = { ...config.daemons, [DAEMON_NAME]: { root: ".", entrypoint: DOCKERFILE, instances: { iad1: 1 } } };
    write("vercel.json", `${JSON.stringify(config, null, 2)}\n`);
  }
  return written;
}

function vercelCommand(root: string): string {
  for (let dir = root; ; dir = path.dirname(dir)) {
    const local = path.join(dir, "node_modules", ".bin", "vercel");
    try {
      accessSync(local, constants.X_OK);
      return local;
    } catch {
      if (dir === path.dirname(dir)) return "vercel";
    }
  }
}

export function runVercelDeploy(root: string, options: { yes?: boolean }): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(vercelCommand(root), ["deploy", "--prod", ...(options.yes ? ["--yes"] : [])], { cwd: root, stdio: "inherit" });
    child.once("error", (error: NodeJS.ErrnoException) =>
      reject(error.code === "ENOENT" ? new Error("teve deploy needs the Vercel CLI. Install it with `npm install --global vercel`.") : error)
    );
    child.once("exit", (code) => (code === 0 ? resolve() : reject(new Error(`vercel deploy exited with code ${code}.`))));
  });
}
