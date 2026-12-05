import type { ToolModelOutputPart } from "../vendor/eve/tools/model-output.js";
export type DeclaredToolFile = Extract<ToolModelOutputPart, {
    type: "file";
}>;
export declare const withDeclaredToolFiles: <T>(files: DeclaredToolFile[], project: () => T) => T;
export declare function declareToolFile(part: ToolModelOutputPart): ToolModelOutputPart;
