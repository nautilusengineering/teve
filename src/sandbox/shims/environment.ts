import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const TEVE_DEV_ENV_FLAG = "TEVE_DEV";

export const isEveDevEnvironment = (): boolean => process.env[TEVE_DEV_ENV_FLAG] === "1";

export const isLocalDevelopmentServer = (): boolean => isEveDevEnvironment();

export const EVE_PACKAGE_NAME = "teve";

const PACKAGE_NAME = "@nautilusengineering/teve";

let installed: { name: string; version: string } | undefined;

export function resolveInstalledPackageInfo(): { name: string; version: string } {
  if (installed !== undefined) return installed;
  for (let directory = path.dirname(fileURLToPath(import.meta.url)); ; directory = path.dirname(directory)) {
    const file = path.join(directory, "package.json");
    const found = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { name?: string; version?: string }) : {};
    if (found.name === PACKAGE_NAME && found.version !== undefined) {
      installed = { name: found.name, version: found.version };
      return installed;
    }
    if (directory === path.dirname(directory)) return { name: EVE_PACKAGE_NAME, version: "0.0.0" };
  }
}

export const resolveSandboxCacheDirectory = (appRoot: string): string =>
  path.join(appRoot, ".teve", "sandbox-cache");

export function withPackageUserAgent(inner?: typeof globalThis.fetch): typeof globalThis.fetch {
  return (input, init) => {
    const headers = new Headers(
      init?.headers ?? (typeof input === "object" && "headers" in input ? input.headers : undefined)
    );
    const existing = headers.get("user-agent");
    if (!existing?.split(/\s+/).includes("teve")) headers.set("user-agent", existing ? `${existing} teve` : "teve");
    return (inner ?? globalThis.fetch)(input, { ...init, headers });
  };
}

export class RetryableError extends Error {
  readonly retryAfter?: Date;

  constructor(message: string, options?: { readonly retryAfter?: Date }) {
    super(message);
    this.name = "RetryableError";
    this.retryAfter = options?.retryAfter;
  }
}
