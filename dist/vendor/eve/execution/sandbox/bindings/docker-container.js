// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/execution/sandbox/bindings/docker-container.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { buildDockerBaseSetupScript } from "./docker-base-setup.js";
import { expectDockerSuccess } from "./docker-utils.js";
import { withDevelopmentSandboxTags } from "../development-run.js";
import { SANDBOX_AGENT_ENV } from "../../../public/sandbox/provider.js";
import { WORKSPACE_ROOT } from "../../../runtime/workspace/types.js";
export const DOCKER_SANDBOX_LABEL = "eve.sandbox";
export const DOCKER_RESOURCES_MOUNT_PATH = "/eve/resources";
const DOCKER_KEEPALIVE_ARGS = ["-c", "sleep 2147483647"];
export async function startDockerContainer(input) {
    const args = [
        "run",
        "-d",
        "--name",
        input.containerName,
        "--label",
        `${DOCKER_SANDBOX_LABEL}=1`,
        "--label",
        `${DOCKER_SANDBOX_LABEL}.role=${input.role}`,
    ];
    for (const [key, value] of Object.entries(withDevelopmentSandboxTags(input.tags) ?? {})) {
        args.push("--label", `${DOCKER_SANDBOX_LABEL}.tag.${key}=${value}`);
    }
    for (const [key, value] of Object.entries({ ...SANDBOX_AGENT_ENV, ...input.options.env })) {
        args.push("-e", `${key}=${value}`);
    }
    if (input.initialNetworkPolicy === "deny-all") {
        args.push("--network", "none");
    }
    if (input.resourcesPath !== undefined) {
        args.push("--mount", `type=bind,src=${input.resourcesPath},dst=${DOCKER_RESOURCES_MOUNT_PATH},readonly`);
    }
    args.push("--workdir", WORKSPACE_ROOT, "--entrypoint", "/bin/sh", input.image, ...DOCKER_KEEPALIVE_ARGS);
    expectDockerSuccess(await input.cli.run(args), `start sandbox container "${input.containerName}" from "${input.image}"`);
}
export async function runDockerBaseSetup(cli, containerName) {
    expectDockerSuccess(await cli.run([
        "exec",
        "--user",
        "root",
        containerName,
        "/bin/sh",
        "-c",
        buildDockerBaseSetupScript(),
    ]), `prepare base runtime in sandbox container "${containerName}"`);
}
export async function stopDockerContainerIfRunning(cli, containerName) {
    await cli.run(["stop", "-t", "0", containerName]).catch(() => { });
}
