import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import type { AgentLocation } from "../project.js";

const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export const internalAgentName = (parent: string, target: string) => `${parent}/subagents/${target}`;
export const isInternalAgent = (name: string) => name.includes("/subagents/");

export function specialistLocations(parent: AgentLocation): { target: string; location: AgentLocation }[] {
  const dir = path.join(parent.dir, "subagents");
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap((entry) => {
    const target = entry.name;
    if (target.startsWith(".")) return [];
    if (!entry.isDirectory()) {
      if (/\.(ts|mts|js|mjs)$/.test(target) && !/\.(test|spec)\./.test(target)) {
        throw new Error(`${dir}/${target}: remote and dynamic subagents are unsupported.`);
      }
      return [];
    }
    if (target === "agent") throw new Error(`${dir}/agent: "agent" is reserved for the root copy.`);
    if (!NAME.test(target)) throw new Error(`${dir}/${target}: invalid subagent name.`);
    return [{ target, location: { name: internalAgentName(parent.name, target), dir: path.join(dir, target) } }];
  });
}

export function requireNativeTasks(harness: string | null | undefined): void {
  if (harness === "claude-code") throw new Error("Managed subagents require the native harness.");
}
