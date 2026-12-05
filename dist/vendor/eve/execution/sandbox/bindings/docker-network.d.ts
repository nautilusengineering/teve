import type { DockerCli } from "./docker-cli.js";
import type { SandboxNetworkPolicy } from "../../../shared/sandbox-network-policy.js";
export declare function assertDockerNetworkPolicy(policy: SandboxNetworkPolicy): asserts policy is "allow-all" | "deny-all";
export declare function setDockerNetworkPolicy(cli: DockerCli, containerName: string, policy: SandboxNetworkPolicy): Promise<void>;
