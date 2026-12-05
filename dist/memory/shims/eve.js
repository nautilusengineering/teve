import { isEveDevEnvironment } from "../../sandbox/shims/environment.js";
import { inMemory } from "../../vendor/eve/public/memory/file/backends/in-memory.js";
export const defineMemoryProvider = (provider) => provider;
const DEVELOPMENT_BACKEND = inMemory();
/**
 * eve picks Vercel Blob on Vercel. teve has no hosted store, so only `teve dev` gets a default: one
 * in-memory backend for the worker process.
 */
export function defaultFileMemoryBackend() {
    const backend = () => {
        if (isEveDevEnvironment())
            return DEVELOPMENT_BACKEND;
        throw new Error("fileMemory() requires an explicit backend outside teve dev. Pass fileMemory({ backend }).");
    };
    return { read: (input) => backend().read(input), write: (input) => backend().write(input) };
}
