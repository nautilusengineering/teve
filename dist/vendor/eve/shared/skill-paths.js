const MODEL_HOME_ROOT = "$HOME";
export const MODEL_SKILL_ROOT = `${MODEL_HOME_ROOT}/.agents/skills`;
const HOME_PROBE_COMMAND = `printf '%s\\n' "$HOME"`;
const sandboxHomeCache = new WeakMap();
export async function resolveSandboxSkillRoot(input) {
    return await resolveSandboxModelPath({ path: MODEL_SKILL_ROOT, sandbox: input.sandbox });
}
export async function resolveSandboxModelPath(input) {
    if (!isModelHomePath(input.path)) {
        return input.path;
    }
    const home = await resolveSandboxHome(input.sandbox);
    if (home !== null) {
        const suffix = input.path.slice(MODEL_HOME_ROOT.length);
        return suffix.length === 0 ? home : `${home === "/" ? "" : home}${suffix}`;
    }
    if (isModelSkillPath(input.path)) {
        return input.sandbox.resolvePath(`skills${input.path.slice(MODEL_SKILL_ROOT.length)}`);
    }
    return input.path;
}
export async function resolveSandboxSkillWritePath(input) {
    return formatSkillPath({
        name: input.name,
        relativePath: input.relativePath,
        root: await resolveSandboxSkillRoot({ sandbox: input.sandbox }),
    });
}
function formatSkillPath(input) {
    return `${input.root}/${input.name}/${input.relativePath}`;
}
async function resolveSandboxHome(sandbox) {
    const cached = sandboxHomeCache.get(sandbox);
    if (cached !== undefined) {
        return await cached;
    }
    const next = probeSandboxHome(sandbox);
    sandboxHomeCache.set(sandbox, next);
    return await next;
}
async function probeSandboxHome(sandbox) {
    try {
        const result = await sandbox.run({ command: HOME_PROBE_COMMAND });
        if (result.exitCode !== 0) {
            return null;
        }
        const home = result.stdout.trim();
        if (!isUsableSandboxHome(home)) {
            return null;
        }
        return normalizeSandboxHome(home);
    }
    catch {
        return null;
    }
}
function isModelHomePath(path) {
    return path === MODEL_HOME_ROOT || path.startsWith(`${MODEL_HOME_ROOT}/`);
}
function isModelSkillPath(path) {
    return path === MODEL_SKILL_ROOT || path.startsWith(`${MODEL_SKILL_ROOT}/`);
}
function isUsableSandboxHome(path) {
    return (path.length > 0 &&
        path.startsWith("/") &&
        !path.includes("\0") &&
        !path.includes("\n") &&
        !path.includes("\r"));
}
function normalizeSandboxHome(home) {
    return home === "/" ? home : home.replace(/\/+$/, "");
}
