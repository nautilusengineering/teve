import type { Dynamic, DynamicContext, InstructionsDefinition } from "@nautilusengineering/teve/instructions";
import { defineDynamic as baseDefineDynamic, defineInstructions } from "@nautilusengineering/teve/instructions";
import type { SandboxSession } from "@nautilusengineering/teve/sandbox";

export type ExtensionDynamicContext = Omit<DynamicContext, "turn"> & {
  turn: DynamicContext["turn"] | null;
  getSandbox(): Promise<SandboxSession>;
};

export function defineDynamic<T>(resolve: (ctx: ExtensionDynamicContext) => T | Promise<T>): Dynamic<T, ExtensionDynamicContext> {
  return baseDefineDynamic(resolve);
}

export { defineInstructions, type InstructionsDefinition };
