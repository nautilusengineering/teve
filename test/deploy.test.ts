import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { cloudConnectConfig } from "../src/connect.js";
import { prepareDeploy } from "../src/deploy.js";

const roots: string[] = [];

function project(files: Record<string, string>): string {
  mkdirSync(path.join(import.meta.dirname, ".tmp-deploy"), { recursive: true });
  const root = mkdtempSync(path.join(import.meta.dirname, ".tmp-deploy", "project-"));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) writeFileSync(path.join(root, name), content);
  return root;
}

const read = (root: string, name: string) => readFileSync(path.join(root, name), "utf8");

afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

describe("the temporal field of teve.config.ts", () => {
  test("a namespace and an API key are enough to reach Temporal Cloud", () => {
    const config = cloudConnectConfig("my-agents.a1b2c", { TEMPORAL_API_KEY: "key" });

    expect(config.namespace).toBe("my-agents.a1b2c");
    expect(config.connectionOptions).toMatchObject({
      address: "my-agents.a1b2c.tmprl.cloud:7233",
      apiKey: "key",
      tls: true,
    });
  });

  test("a namespace that uses mTLS takes its certificate from the TEMPORAL_TLS_* variables", () => {
    const config = cloudConnectConfig("my-agents.a1b2c", {
      TEMPORAL_TLS_CLIENT_CERT_DATA: "certificate",
      TEMPORAL_TLS_CLIENT_KEY_DATA: "key",
    });

    expect(config.connectionOptions.address).toBe("my-agents.a1b2c.tmprl.cloud:7233");
    expect(config.connectionOptions.apiKey).toBeUndefined();
    const tls = config.connectionOptions.tls as { clientCertPair: { crt: Uint8Array; key: Uint8Array } };
    expect(Buffer.from(tls.clientCertPair.crt).toString()).toBe("certificate");
    expect(Buffer.from(tls.clientCertPair.key).toString()).toBe("key");
  });

  test("a namespace with no credentials fails with the name of the variable to set", () => {
    expect(() => cloudConnectConfig("my-agents.a1b2c", {})).toThrow(/Set TEMPORAL_API_KEY/);
  });

  test("an address or a bare name is refused, because the address follows from <namespace>.<account>", () => {
    expect(() => cloudConnectConfig("my-agents.a1b2c.tmprl.cloud:7233", { TEMPORAL_API_KEY: "key" })).toThrow(
      /not a Temporal Cloud namespace/
    );
    expect(() => cloudConnectConfig("default", { TEMPORAL_API_KEY: "key" })).toThrow(/not a Temporal Cloud namespace/);
  });
});

describe("teve deploy", () => {
  test("a pnpm project gets a Dockerfile, a .dockerignore and a daemon in vercel.json", () => {
    const root = project({ "package.json": JSON.stringify({ packageManager: "pnpm@12.17.0" }), "pnpm-lock.yaml": "" });

    expect(prepareDeploy(root)).toEqual(["Dockerfile.teve", ".dockerignore", "vercel.json"]);

    expect(read(root, "Dockerfile.teve").split("\n")).toEqual([
      "# Written by `teve deploy`. teve does not overwrite this file, so you can change it.",
      "FROM node:24-slim",
      "RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*",
      "WORKDIR /app",
      "RUN corepack enable",
      "COPY . .",
      "RUN pnpm install --frozen-lockfile",
      'CMD ["node_modules/.bin/teve", "start"]',
      "",
    ]);
    expect(read(root, ".dockerignore").split("\n")).toEqual(expect.arrayContaining(["node_modules", ".env*"]));
    expect(JSON.parse(read(root, "vercel.json"))).toEqual({
      $schema: "https://openapi.vercel.sh/vercel.json",
      daemons: { teve: { root: ".", entrypoint: "Dockerfile.teve", instances: { iad1: 1 } } },
    });
  });

  test("a pnpm project with no packageManager field installs pnpm from npm", () => {
    const root = project({ "package.json": "{}", "pnpm-lock.yaml": "" });
    prepareDeploy(root);

    expect(read(root, "Dockerfile.teve")).toContain("RUN npm install --global pnpm\n");
  });

  test("an npm project installs with npm ci", () => {
    const root = project({ "package.json": "{}", "package-lock.json": "{}" });
    prepareDeploy(root);

    expect(read(root, "Dockerfile.teve")).toContain("COPY . .\nRUN npm ci\n");
  });

  test("a second run changes nothing, and it keeps what the project already has", () => {
    const root = project({
      "package.json": "{}",
      "Dockerfile.teve": "FROM scratch\n",
      "vercel.json": JSON.stringify({ crons: [{ path: "/api/cron", schedule: "0 0 * * *" }] }),
    });

    expect(prepareDeploy(root)).toEqual([".dockerignore", "vercel.json"]);
    expect(read(root, "Dockerfile.teve")).toBe("FROM scratch\n");
    expect(JSON.parse(read(root, "vercel.json"))).toEqual({
      crons: [{ path: "/api/cron", schedule: "0 0 * * *" }],
      daemons: { teve: { root: ".", entrypoint: "Dockerfile.teve", instances: { iad1: 1 } } },
    });

    writeFileSync(
      path.join(root, "vercel.json"),
      JSON.stringify({ daemons: { teve: { root: ".", entrypoint: "Dockerfile.teve", instances: { iad1: 3 } } } })
    );
    expect(prepareDeploy(root)).toEqual([]);
    expect(JSON.parse(read(root, "vercel.json")).daemons.teve.instances).toEqual({ iad1: 3 });
  });

  test("a project with vercel.toml is refused, with the entry to add", () => {
    const root = project({ "package.json": "{}", "vercel.toml": "" });

    expect(() => prepareDeploy(root)).toThrow(/Add a daemon named "teve" to vercel.toml/);
  });

  test("a directory with no package.json is refused", () => {
    expect(() => prepareDeploy(project({}))).toThrow(/needs a package.json/);
  });
});
