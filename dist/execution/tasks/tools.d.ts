import type { ToolManifest } from "../../types.js";
import { type TaskCatalog } from "./types.js";
export declare const markTaskRead: <T extends object>(definition: T) => T;
export declare const isTaskRead: (definition: object) => boolean;
export declare const approvalExempt: (tool: ToolManifest) => boolean;
export declare const isManagedTaskTool: ({ workflow }: ToolManifest) => boolean;
export declare function taskTools(catalog: TaskCatalog, hasProgram?: boolean): ToolManifest[];
