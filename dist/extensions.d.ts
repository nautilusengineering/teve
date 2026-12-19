import { type Dynamic } from "./define.js";
import type { ExtensionDynamicContext } from "./extensions/shims/instructions.js";
export type ProjectInstructions = Dynamic<unknown, ExtensionDynamicContext>;
export declare function readProjectInstructions(project: ProjectInstructions, context: Omit<ExtensionDynamicContext, "memo" | "messages">, abortSignal: AbortSignal): Promise<string | undefined>;
export interface ExtensionMount {
    name: string;
    file: string;
    overrides?: string;
    declaration: string;
    specifier: string;
}
export declare const MODULE_FILE: RegExp;
export declare function discoverExtensions(dir: string): Promise<ExtensionMount[]>;
export declare function importExtension(root: string, buildDir: string, mount: ExtensionMount, files: string[]): Promise<{
    file: string;
    modules: Map<string, {
        readonly exports: Record<string, unknown>;
        readonly file: string;
    }>;
}>;
