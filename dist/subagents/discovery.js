import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
export const internalAgentName = (parent, target) => `${parent}/subagents/${target}`;
export const isInternalAgent = (name) => name.includes("/subagents/");
export function specialistEntries(parent) {
    const dir = path.join(parent, "subagents");
    if (!existsSync(dir))
        return [];
    const seen = new Set();
    return readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap((entry) => {
        if (entry.name.startsWith("."))
            return [];
        const module = /(?<!\.d)\.m?[jt]s$/;
        if (!entry.isDirectory() && (!entry.isFile() || !module.test(entry.name) || /\.(test|spec)\./.test(entry.name)))
            return [];
        const target = entry.isDirectory() ? entry.name : entry.name.replace(module, "");
        if (seen.has(target))
            throw new Error(`${dir}/${target}: duplicate subagent name.`);
        seen.add(target);
        if (target === "agent")
            throw new Error(`${dir}/agent: "agent" is reserved for the root copy.`);
        if (!NAME.test(target))
            throw new Error(`${dir}/${target}: invalid subagent name.`);
        return [{ target, dir: path.join(dir, entry.name) }];
    });
}
export function requireNativeTasks(harness) {
    if (harness === "claude-code")
        throw new Error("Managed subagents require the native harness.");
}
