// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/sandbox/providers/just-bash.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { createJustBashSandboxProvider } from "../runtime/bindings/just-bash-loader.js";
import type { JustBashSandboxCreateOptions } from "../contracts/just-bash-sandbox.js";
import { defineSandboxProvider, type WithPrepareOption } from "../../public/sandbox/provider.js";
import type { SandboxSession } from "../../public/sandbox/index.js";

/** just-bash create options plus `prepare`, which receives a {@link SandboxSession}. */
export type JustBashEnvironmentOptions = WithPrepareOption<
  JustBashSandboxCreateOptions,
  SandboxSession
>;

/**
 * Sandbox provider that gives each session a pure-JavaScript shell and virtual filesystem, with no
 * container, VM, native processes, or network isolation.
 */
export const JustBashSandbox = defineSandboxProvider({
  name: "just-bash",
  environment: (options: JustBashSandboxCreateOptions) => createJustBashSandboxProvider(options),
});
