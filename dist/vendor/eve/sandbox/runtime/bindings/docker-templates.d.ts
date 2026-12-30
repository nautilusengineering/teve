import { type DockerCli } from "./docker-cli.js";
import type { ResolvedDockerSandboxOptions } from "./docker-options.js";
export declare const DOCKER_TEMPLATE_IMAGE_REPOSITORY = "eve-sandbox-template";
export declare function pruneDockerSandboxTemplates(input: {
    readonly appRoot: string;
    readonly dockerCli?: DockerCli;
    readonly now?: number;
    readonly recentWindowMs?: number;
    readonly retainCount?: number;
}): Promise<void>;
export declare function dockerTemplateImageReference(input: {
    readonly optionsHash: string;
    readonly templateKey: string;
}): string;
export declare function resolveDockerTemplateMarkerPath(storagePath: string, input: {
    readonly optionsHash: string;
    readonly templateKey: string;
}): string;
export declare function touchDockerTemplateMarker(markerPath: string, imageReference: string): Promise<void>;
export declare function dockerImageExists(cli: DockerCli, imageReference: string): Promise<boolean>;
export declare function commitDockerTemplateImage(input: {
    readonly cli: DockerCli;
    readonly containerIdentity: string;
    readonly imageReference: string;
    readonly templateKey: string;
}): Promise<"committed" | "reused">;
export declare function isTransientDockerPullError(output: string): boolean;
export declare function ensureDockerBaseImage(cli: DockerCli, options: ResolvedDockerSandboxOptions, retryDelaysMs?: readonly number[]): Promise<void>;
