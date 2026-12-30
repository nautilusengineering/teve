// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/sandbox/providers/just-bash.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { createJustBashSandboxProvider } from "../runtime/bindings/just-bash-loader.js";
import { defineSandboxProvider } from "../../public/sandbox/provider.js";
/**
 * Sandbox provider that gives each session a pure-JavaScript shell and virtual filesystem, with no
 * container, VM, native processes, or network isolation.
 */
export const JustBashSandbox = defineSandboxProvider({
    name: "just-bash",
    environment: (options) => createJustBashSandboxProvider(options),
});
