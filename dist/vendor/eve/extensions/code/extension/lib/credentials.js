import { toolingPaths } from "./tooling.js";
const headersBySandbox = new WeakMap();
const policyQueues = new WeakMap();
const environmentQueues = new WeakMap();
/**
 * Makes a GitHub token available to `git` and `gh` in a sandbox.
 * Firewall delivery, the default, injects it as an authorization header for `github.com` and `api.github.com`; `command` delivery writes it into git config and `GH_TOKEN`.
 */
export async function authenticateGitHub(sandbox, options) {
    const authorization = `Basic ${Buffer.from(`x-access-token:${options.token}`).toString("base64")}`;
    if (options.delivery === "command") {
        const configured = await sandbox.run({
            command: `git config --global http.https://github.com/.extraheader ${shellQuote(`Authorization: ${authorization}`)}`,
        });
        if (configured.exitCode !== 0) {
            throw new Error(`Failed to configure GitHub authentication for git: ${configured.stderr}`);
        }
        await writeToolEnvironment(sandbox, "GH_TOKEN", options.token);
        return;
    }
    await brokerRules(sandbox, {
        "github.com": { authorization },
        "api.github.com": { authorization },
    }, options.broker);
}
/**
 * Makes a Vercel token available to the Vercel CLI in a sandbox.
 * Firewall delivery, the default, injects it as a bearer authorization header for `vercel.com` and `api.vercel.com`; `command` delivery writes it into `VERCEL_TOKEN`.
 */
export async function authenticateVercel(sandbox, options) {
    if (options.delivery === "command") {
        await writeToolEnvironment(sandbox, "VERCEL_TOKEN", options.token);
        return;
    }
    const headers = { authorization: `Bearer ${options.token}` };
    await brokerRules(sandbox, { "api.vercel.com": headers, "vercel.com": headers }, options.broker);
}
async function brokerRules(sandbox, rules, custom) {
    if (custom !== undefined) {
        await custom(sandbox, rules);
        return;
    }
    if (!hasMutableNetworkPolicy(sandbox)) {
        throw new Error('eve-code firewall credential delivery requires a sandbox provider with mutable network policy (setNetworkPolicy). Use delivery: "command" or pass a broker callback.');
    }
    const byHost = headersBySandbox.get(sandbox) ?? new Map();
    for (const [host, headers] of Object.entries(rules)) {
        byHost.set(host, { ...byHost.get(host), ...headers });
    }
    headersBySandbox.set(sandbox, byHost);
    const previous = policyQueues.get(sandbox) ?? Promise.resolve();
    const next = previous.then(async () => {
        const allow = {
            "*": [],
        };
        for (const [host, headers] of byHost) {
            allow[host] = [{ transform: [{ headers }] }];
        }
        await sandbox.setNetworkPolicy({ allow });
    });
    policyQueues.set(sandbox, next);
    try {
        await next;
    }
    finally {
        if (policyQueues.get(sandbox) === next)
            policyQueues.delete(sandbox);
    }
}
async function writeToolEnvironment(sandbox, name, value) {
    const previous = environmentQueues.get(sandbox) ?? Promise.resolve();
    const next = previous.then(async () => {
        const path = toolingPaths(sandbox).env;
        const existing = (await sandbox.readTextFile({ path })) ?? "";
        const lines = existing
            .split("\n")
            .filter((line) => line.length > 0 && !line.startsWith(`export ${name}=`));
        lines.push(`export ${name}=${shellQuote(value)}`);
        await sandbox.writeTextFile({ path, content: `${lines.join("\n")}\n` });
        const secured = await sandbox.run({ command: `chmod 600 ${shellQuote(path)}` });
        if (secured.exitCode !== 0) {
            throw new Error(`Failed to secure eve-code CLI environment: ${secured.stderr}`);
        }
    });
    environmentQueues.set(sandbox, next);
    try {
        await next;
    }
    finally {
        if (environmentQueues.get(sandbox) === next)
            environmentQueues.delete(sandbox);
    }
}
function hasMutableNetworkPolicy(sandbox) {
    return "setNetworkPolicy" in sandbox;
}
function shellQuote(value) {
    return `'${value.replaceAll("'", `'"'"'`)}'`;
}
