import { type DockerCli } from "./docker-cli.js";
import { type DockerSandboxExtensions } from "./docker-connection.js";
import type { DockerSandboxEnvironmentOptions, DockerSandboxRuntimeOptions } from "../../../public/sandbox/docker-sandbox.js";
import { type SandboxProviderImplementation } from "../../../public/sandbox/provider.js";
export { DOCKER_TEMPLATE_IMAGE_REPOSITORY, pruneDockerSandboxTemplates, } from "./docker-templates.js";
export declare const DOCKER_PROVIDER_NAME = "docker";
type DockerSandboxPreparedArtifact = {
    readonly imageReference: string;
};
type DockerSandboxSessionState = {
    readonly containerName: string;
    readonly version: 2;
};
export type DockerSandboxProviderOptions = Omit<DockerSandboxEnvironmentOptions, "prepare">;
export declare function createDockerSandboxProvider(createOptions: DockerSandboxProviderOptions, dockerCli?: DockerCli): SandboxProviderImplementation<DockerSandboxRuntimeOptions, DockerSandboxPreparedArtifact, DockerSandboxSessionState, DockerSandboxExtensions>;
