import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
const isDirectory = (target) => existsSync(target) && statSync(target).isDirectory();
function packageName(root) {
    const file = path.join(root, "package.json");
    const name = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).name : undefined;
    return name?.split("/").pop() || path.basename(root);
}
export function findProject(root) {
    if (isDirectory(path.join(root, "agent"))) {
        return { root, agents: [{ name: packageName(root), dir: path.join(root, "agent") }] };
    }
    const workspace = path.join(root, "agents");
    const agents = (isDirectory(workspace) ? readdirSync(workspace).sort() : []).flatMap((name) => {
        const nested = path.join(workspace, name, "agent");
        if (isDirectory(nested))
            return [{ name, dir: nested }];
        const flat = path.join(workspace, name);
        if (!isDirectory(flat))
            return [];
        const marks = readdirSync(flat).some((file) => file === "instructions.md" || /^agent\.(ts|mts|js|mjs)$/.test(file));
        return marks ? [{ name, dir: flat }] : [];
    });
    if (agents.length === 0) {
        throw new Error(`No agent found in ${root}. Create agent/agent.ts and agent/instructions.md, or agents/<name>/agent/ for several agents.`);
    }
    return { root, agents };
}
