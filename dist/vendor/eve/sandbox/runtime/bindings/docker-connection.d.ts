import type { DockerCli } from "./docker-cli.js";
import type { DockerSandboxSession } from "../../../public/sandbox/docker.js";
import type { SandboxConnection } from "../../../public/sandbox/provider.js";
export type DockerSandboxExtensions = Pick<DockerSandboxSession, "setNetworkPolicy">;
export declare function createDockerConnection(input: {
    readonly cli: DockerCli;
    readonly containerIdentity: string;
}): SandboxConnection<DockerSandboxExtensions>;
