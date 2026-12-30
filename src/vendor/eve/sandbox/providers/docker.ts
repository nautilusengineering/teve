// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/sandbox/providers/docker.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import type { DockerCli } from "../runtime/bindings/docker-cli.js";
import type { DockerSandboxProviderOptions } from "../runtime/bindings/docker.js";
import {
  createDockerSandboxProvider,
  DOCKER_PROVIDER_NAME,
} from "../runtime/bindings/local.js";
import type {
  DockerSandboxEnvironmentOptions,
  DockerSandboxRuntimeOptions,
  DockerSandboxSession,
} from "../contracts/docker-sandbox.js";
import { defineSandboxProvider, type SandboxProvider } from "../../public/sandbox/provider.js";
import type { SandboxEnvironment } from "../../context/sandbox-environment.js";

export type {
  DockerSandboxEnvironmentOptions,
  DockerSandboxRuntimeOptions,
} from "../contracts/docker-sandbox.js";

type DockerfileEnvironmentInput = Omit<DockerSandboxEnvironmentOptions, "image">;

/** Defines the Docker provider over `dockerCli`, the real `docker` CLI unless tests inject one. */
export function defineDockerSandboxProvider(
  dockerCli?: DockerCli,
): SandboxProvider<
  DockerSandboxEnvironmentOptions,
  DockerSandboxRuntimeOptions,
  DockerSandboxSession
> {
  return defineSandboxProvider({
    name: DOCKER_PROVIDER_NAME,
    environment: (options: DockerSandboxProviderOptions) =>
      createDockerSandboxProvider(options, dockerCli),
  });
}

const provider = defineDockerSandboxProvider();

/**
 * Sandbox provider that runs each sandbox in a local Docker container. Use `image(reference)` for
 * an existing image, or `dockerfile()` for eve's default image or `agent/sandbox/Dockerfile`.
 */
export const DockerSandbox = {
  ...provider,
  dockerfile(
    options: DockerfileEnvironmentInput = {},
  ): SandboxEnvironment<DockerSandboxRuntimeOptions, DockerSandboxSession> {
    return provider.environment(options);
  },
  image(
    reference: string,
    options: DockerfileEnvironmentInput = {},
  ): SandboxEnvironment<DockerSandboxRuntimeOptions, DockerSandboxSession> {
    return provider.environment({ ...options, image: reference });
  },
};
