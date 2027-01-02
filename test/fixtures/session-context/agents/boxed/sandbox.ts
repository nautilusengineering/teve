import { defineSandbox } from "@nautilusengineering/teve/sandbox";
import { JustBashSandbox } from "@nautilusengineering/teve/sandbox/just-bash";

export const environment = JustBashSandbox.environment();

export default defineSandbox(({ session }) => {
  const shared = globalThis as { boxedSandboxSessions?: unknown[] };
  (shared.boxedSandboxSessions ??= []).push(structuredClone(session));
  return environment.open();
});
