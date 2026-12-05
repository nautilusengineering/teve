/** The file of the starter agent, which `teve init` writes when the directory has no agent. */
export declare const STARTER_AGENT = "agent/agent.ts";
/** A package manager that `teve init` can install teve with. */
export type PackageManager = "npm" | "pnpm" | "yarn" | "bun";
/** The package manager of the project's lockfile, or else the one that ran `teve init`, or else npm. */
export declare function packageManager(root: string, userAgent?: string): PackageManager;
/** Writes each project file that `root` lacks, and returns their paths relative to `root`. */
export declare function scaffold(root: string, manager: PackageManager): string[];
/** Adds teve and Zod to the project in `root`, or installs its packages when it lists both. */
export declare function installTeve(root: string, manager: PackageManager): void;
