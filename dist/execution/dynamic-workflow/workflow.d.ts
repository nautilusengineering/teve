import type { JSONValue } from "ai";
import type { ProgramHostRequest, ProgramStepInput } from "../code-mode/types.js";
interface ProgramHost {
    reserveHistory(bytes: number): void;
    dispatch(request: ProgramHostRequest): Promise<JSONValue>;
    progress(update: JSONValue): void;
}
type Start = Extract<ProgramStepInput, {
    step: 0;
}>;
export declare function driveProgram(start: Start, host: ProgramHost): Promise<JSONValue>;
export {};
