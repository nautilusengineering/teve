import type { Dynamic, DynamicContext, InstructionsDefinition } from "@nautilusengineering/teve/instructions";
import { defineInstructions } from "@nautilusengineering/teve/instructions";
import type { SandboxSession } from "@nautilusengineering/teve/sandbox";
export type ExtensionDynamicContext = Omit<DynamicContext, "turn"> & {
    turn: DynamicContext["turn"] | null;
    getSandbox(): Promise<SandboxSession>;
};
export declare function defineDynamic<T>(resolve: (ctx: ExtensionDynamicContext) => T | Promise<T>): Dynamic<T, ExtensionDynamicContext>;
export { defineInstructions, type InstructionsDefinition };
