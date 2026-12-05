import { createDockerSandboxProvider, DOCKER_PROVIDER_NAME, } from "../../execution/sandbox/bindings/local.js";
import { defineSandboxProvider } from "../../public/sandbox/provider.js";
/** Defines the Docker provider over `dockerCli`, the real `docker` CLI unless tests inject one. */
export function defineDockerSandboxProvider(dockerCli) {
    return defineSandboxProvider({
        name: DOCKER_PROVIDER_NAME,
        environment: (options) => createDockerSandboxProvider(options, dockerCli),
    });
}
const provider = defineDockerSandboxProvider();
/**
 * Sandbox provider that runs each sandbox in a local Docker container. Use `image(reference)` for
 * an existing image, or `dockerfile()` for eve's default image or `agent/sandbox/Dockerfile`.
 */
export const DockerSandbox = {
    ...provider,
    dockerfile(options = {}) {
        return provider.environment(options);
    },
    image(reference, options = {}) {
        return provider.environment({ ...options, image: reference });
    },
};
