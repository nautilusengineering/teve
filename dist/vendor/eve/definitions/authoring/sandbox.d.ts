import type { SandboxSelector } from "../../context/sandbox-environment.js";
export type { SandboxCommandResult, SandboxProcess, SandboxReadBinaryFileOptions, SandboxReadFileOptions, SandboxRemovePathOptions, SandboxReadTextFileOptions, SandboxRunOptions, SandboxSession, RuntimeSandboxSession, SandboxSpawnOptions, SandboxWriteBinaryFileOptions, SandboxWriteFileOptions, SandboxWriteFilesOptions, SandboxWriteTextFileOptions, } from "../../shared/sandbox-session.js";
export type { SandboxOpenArguments, SandboxEnvironment, SandboxSelector, SandboxSelectorContext, } from "../../context/sandbox-environment.js";
/**
 * Defines the sandbox selector for an agent's `sandbox.ts`. The selector opens the session's sandbox,
 * usually with `environment.open()`, and runs until it succeeds once; later steps resume that sandbox.
 */
export declare function defineSandbox(definition: SandboxSelector): SandboxSelector;
/**
 * Defines a subagent's sandbox as the sandbox of the parent that called it, so both share one
 * sandbox owned by the parent's session.
 */
export declare function defineParentSandbox(): SandboxSelector;
