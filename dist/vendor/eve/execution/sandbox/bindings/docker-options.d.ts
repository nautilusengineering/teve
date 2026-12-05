import type { DockerSandboxEnvironmentOptions, DockerSandboxPullPolicy } from "../../../public/sandbox/docker-sandbox.js";
export declare const DEFAULT_DOCKER_SANDBOX_IMAGE: string;
export interface ResolvedDockerSandboxOptions {
    readonly env: Readonly<Record<string, string>>;
    readonly image: string;
    readonly pullPolicy: DockerSandboxPullPolicy;
}
export declare function resolveDockerSandboxOptions(options?: DockerSandboxEnvironmentOptions): ResolvedDockerSandboxOptions;
export declare function createDockerSandboxOptionsHash(options: ResolvedDockerSandboxOptions): string;
