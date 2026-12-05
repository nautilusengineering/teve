import { createVercelSandbox } from "../../execution/sandbox/bindings/vercel.js";
import { defineSandboxProvider, } from "../../public/sandbox/provider.js";
/** Sandbox provider that runs each session's sandbox as a persistent Vercel Sandbox. */
export const VercelSandbox = defineSandboxProvider({
    name: "vercel",
    environment: (options) => createVercelSandbox({ createOptions: options }),
});
