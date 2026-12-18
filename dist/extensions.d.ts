import { type ToolContext } from "./define.js";
export declare function readProjectInstructions(getSandbox: ToolContext["getSandbox"], signal: AbortSignal): Promise<string | undefined>;
export interface ExtensionMount {
    name: string;
    file: string;
    overrides?: string;
    declaration: string;
    specifier: string;
}
export declare function discoverExtensions(dir: string): Promise<ExtensionMount[]>;
export declare function importExtension(root: string, buildDir: string, mount: ExtensionMount, files: string[]): Promise<{
    file: string;
    modules: Map<string, {
        readonly exports: Record<string, unknown>;
        readonly file: string;
    }>;
}>;
