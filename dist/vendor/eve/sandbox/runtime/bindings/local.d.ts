export { createDockerSandboxProvider, DOCKER_PROVIDER_NAME, pruneDockerSandboxTemplates, } from "./docker.js";
export { isLinuxDockerDaemonAvailableSync } from "./docker-cli.js";
export { createJustBashSandboxProvider, JUST_BASH_PROVIDER_NAME, pruneJustBashSandboxTemplates, } from "./just-bash.js";
export { stopDevelopmentSandboxResources } from "../development-cleanup.js";
export declare function pruneLocalSandboxTemplates(input: {
    readonly appRoot: string;
    readonly now?: number;
    readonly recentWindowMs?: number;
    readonly retainCount?: number;
}): Promise<void>;
export declare function pruneLocalSandboxTemplatesInBackground(appRoot: string): void;
