// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/execution/sandbox/bindings/local.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import {
  DockerDaemonUnavailableError,
  DockerUnavailableError,
} from "./docker-cli.js";
import { pruneDockerSandboxTemplates } from "./docker.js";
import { pruneJustBashSandboxTemplates } from "./just-bash.js";

export {
  createDockerSandboxProvider,
  DOCKER_PROVIDER_NAME,
  pruneDockerSandboxTemplates,
} from "./docker.js";
export { isLinuxDockerDaemonAvailableSync } from "./docker-cli.js";
export {
  createJustBashSandboxProvider,
  JUST_BASH_PROVIDER_NAME,
  pruneJustBashSandboxTemplates,
} from "./just-bash.js";
export { stopDevelopmentSandboxResources } from "../development-cleanup.js";

export async function pruneLocalSandboxTemplates(input: {
  readonly appRoot: string;
  readonly now?: number;
  readonly recentWindowMs?: number;
  readonly retainCount?: number;
}): Promise<void> {
  await Promise.all([
    pruneJustBashSandboxTemplates(input),
    pruneDockerSandboxTemplates(input).catch((error: unknown) => {
      if (
        error instanceof DockerUnavailableError ||
        error instanceof DockerDaemonUnavailableError
      ) {
        return;
      }
      throw error;
    }),
  ]);
}

export function pruneLocalSandboxTemplatesInBackground(appRoot: string): void {
  void pruneLocalSandboxTemplates({ appRoot }).catch((error) => {
    console.warn(`[eve:sandbox] failed to prune stale local templates: ${errorMessage(error)}`);
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
