// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/sandbox/runtime/bindings/vercel-base-runtime.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { createVercelTimeout } from "./vercel-timeout.js";
import { buildDockerBaseSetupScript } from "./docker-base-setup.js";
export async function ensureVercelSandboxBaseRuntime(sandbox) {
    const timeout = createVercelTimeout(sandbox);
    try {
        await timeout.run(() => runSandboxInitializationStep(sandbox, {
            failureMessage: "Failed to initialize Vercel sandbox base runtime.",
            script: buildDockerBaseSetupScript(),
        }));
    }
    finally {
        await timeout.close();
    }
}
export async function applyInitialVercelNetworkPolicy(sandbox, networkPolicy) {
    if (networkPolicy !== undefined) {
        await sandbox.update({ networkPolicy });
    }
}
export function withBaseSetupNetworkPolicy(createOptions) {
    return { ...createOptions, networkPolicy: "allow-all" };
}
export function createVercelNetworkPolicySetter(sandbox) {
    return async (policy, options) => {
        const networkPolicy = toVercelNetworkPolicy(policy);
        if (options?.persist === false) {
            await sandbox.updateNetworkPolicy(networkPolicy);
            return;
        }
        await sandbox.update({ networkPolicy });
    };
}
export function toVercelNetworkPolicy(policy) {
    return policy;
}
async function runSandboxInitializationStep(sandbox, input) {
    const result = await runInitializationCommand(sandbox, input.script);
    if (result === null) {
        return;
    }
    const sudoResult = await runInitializationCommandWithSudo(sandbox, input.script);
    if (sudoResult === null) {
        return;
    }
    const output = [result, sudoResult].filter(Boolean).join("\n");
    throw new Error(`${input.failureMessage}${output ? `\n${output}` : ""}`);
}
async function runInitializationCommand(sandbox, script) {
    return await readInitializationFailure(await sandbox.runCommand({
        args: ["-lc", script],
        cmd: "bash",
    }));
}
async function runInitializationCommandWithSudo(sandbox, script) {
    return await readInitializationFailure(await sandbox.runCommand({
        args: ["-n", "bash", "-lc", script],
        cmd: "sudo",
    }));
}
async function readInitializationFailure(result) {
    if (result.exitCode === 0) {
        return null;
    }
    const stdout = await result.stdout();
    const stderr = await result.stderr();
    return [stdout.trim(), stderr.trim()].filter(Boolean).join("\n");
}
