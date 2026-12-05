import type { ProgramStepInput, ProgramStepResult } from "./types.js";
export declare function runWorkflowProgramStep(input: ProgramStepInput, abortSignal?: AbortSignal): Promise<ProgramStepResult>;
