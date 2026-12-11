import { randomBytes } from "node:crypto";
import { existsSync, watch } from "node:fs";
import path from "node:path";
import { parseArgs, styleText } from "node:util";
import { Client } from "@temporalio/client";
import { DefaultLogger, Runtime } from "@temporalio/worker";
import { createChannelHandler } from "./channels/host.js";
import { serveChannels } from "./channels/server.js";
import { createUiRoutes } from "./channels/ui.js";
import { createChat } from "./chat.js";
import { createConnectionCallbackRoutes } from "./connections/callback-route.js";
import { connectFromEnv, connectLocal } from "./connect.js";
import { DAEMON_NAME, prepareDeploy, runVercelDeploy } from "./deploy.js";
import { installTeve, packageManager, scaffold, STARTER_AGENT } from "./init.js";
import { AgentRegistry, loadConfig } from "./loader.js";
import { TEVE_DEV_ENV_FLAG } from "./sandbox/shims/environment.js";
import { findProject } from "./project.js";
import { createDevScheduleRoutes } from "./schedules/dev-route.js";
import { syncSchedules } from "./schedules/sync.js";
import { DEFAULT_TASK_QUEUE } from "./types.js";
import { DEVELOPMENT_WORKFLOW_SECRET_ENV } from "./vendor/eve/internal/application/dev-transport.js";
import { createTeveWorker, localToolArtifactStore } from "./worker.js";
const USAGE = `teve <command> [options]

Commands
  init    Create a project with an agent in a directory, or add teve to the
          project there: teve init my-agent, or teve init .
  dev     Serve the agents in this directory on a local Temporal server,
          reload them when a file changes, and open a chat
  start   Serve the agents on the Temporal server in TEMPORAL_ADDRESS, or on
          the Temporal Cloud namespace in teve.config.ts
  deploy  Deploy the worker to Vercel production as a Daemon
  chat    Chat with an agent that a worker is already serving
  info    List the agents, tools and skills found in this directory

Options
  --agent <name>     Agent to chat with, when the project has several
  --session <name>   Conversation to open or continue (default "dev")
  --remote           chat: use the Temporal Cloud namespace in teve.config.ts
  -y, --yes          deploy: accept the Vercel CLI's defaults without questions
`;
const dim = (text) => styleText("dim", text);
function pickAgent(names, requested) {
    if (requested !== undefined && !names.includes(requested)) {
        throw new Error(`No agent named "${requested}". Agents: ${names.join(", ")}.`);
    }
    const agent = requested ?? (names.length === 1 ? names[0] : undefined);
    if (agent === undefined)
        throw new Error(`Pick an agent with --agent. Agents: ${names.join(", ")}.`);
    return agent;
}
function firstLine(description) {
    const line = description.split("\n", 1)[0] ?? "";
    return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}
function describe(registry) {
    return registry.names().flatMap((name) => {
        const agent = registry.get(name);
        return [
            `${name}  ${dim(agent.manifest.harness ? `${agent.manifest.model} on ${agent.manifest.harness}` : agent.manifest.model)}`,
            ...agent.manifest.tools.map((tool) => `  tool   ${tool.name}  ${dim(firstLine(tool.description))}`),
            ...agent.skills.map((skill) => `  skill  ${skill.name}  ${dim(skill.description)}`),
            ...(agent.sandbox ? [`  sandbox  ${dim(agent.sandbox.providerName)}`] : []),
            ...[...agent.channels].flatMap(([channel, definition]) => definition.routes.map((route) => `  channel  ${channel}  ${dim(`${route.method} ${route.path}`)}`)),
            ...agent.connections.map((connection) => `  connection  ${connection.connectionName}  ${dim(connection.url)}`),
            ...[...agent.fixedSchedules].map(([name, schedule]) => `  schedule  ${name}  ${dim(`${schedule.cron} ${schedule.timezone ?? "UTC"}`)}`),
            ...[...agent.schedules].map(([name, schedules]) => `  schedules  ${name}  ${dim(schedules.logicalPath)}`),
        ];
    });
}
async function serveProjectChannels(registry, client, taskQueue, devAgent) {
    const channels = createChannelHandler({ registry, client, taskQueue, ...(devAgent !== undefined && { devAgent }) });
    const routes = channels.routes();
    const shared = [...new Set(routes.filter((route, index) => routes.indexOf(route) !== index))];
    if (shared.length > 0) {
        throw new Error(`More than one channel serves ${shared.join(", ")}. Give each channel routes of its own.`);
    }
    const callbacks = createConnectionCallbackRoutes({ client });
    if (devAgent === undefined) {
        const port = Number(process.env.PORT ?? 3000);
        const server = await serveChannels(async (request, info) => (await callbacks(request)) ?? (await channels(request, info)), port);
        console.log(dim(`Routes on http://localhost:${port}`));
        return () => void server.close();
    }
    const page = createUiRoutes();
    const schedules = createDevScheduleRoutes({ registry, client, ...(taskQueue !== undefined && { taskQueue }), agent: devAgent });
    const handler = async (request, info) => (await callbacks(request)) ??
        (await schedules(request, info)) ??
        (await page(request, info)) ??
        (await channels(request, info));
    const first = Number(process.env.PORT ?? 3000);
    const last = process.env.PORT === undefined ? first + 20 : first;
    for (let port = first;; port += 1) {
        try {
            const server = await serveChannels(handler, port, "127.0.0.1");
            registry.publicUrl = `http://127.0.0.1:${port}`;
            console.log(`Chat in your browser: http://127.0.0.1:${port}`);
            return () => {
                server.closeAllConnections();
                server.close();
            };
        }
        catch (error) {
            if (error.code !== "EADDRINUSE" || port >= last)
                throw error;
        }
    }
}
async function loadRegistry(root) {
    const registry = new AgentRegistry(root);
    const errors = await registry.load();
    if (errors.length > 0)
        throw new Error(errors.join("\n"));
    return registry;
}
function watchAgents(root, registry, notify) {
    let timer;
    let reloading = Promise.resolve();
    const reload = (file) => {
        reloading = reloading.then(async () => {
            const errors = await registry.load();
            notify(errors.length > 0 ? `↻ ${file} changed, but it did not load:\n${errors.join("\n")}` : `↻ reloaded ${file}`);
        });
    };
    const watchers = findProject(root).agents.map((agent) => watch(agent.dir, { recursive: true }, (_event, file) => {
        clearTimeout(timer);
        timer = setTimeout(() => reload(path.join(path.relative(root, agent.dir), String(file))), 100);
    }));
    return () => watchers.forEach((watcher) => watcher.close());
}
async function withLink(link, work) {
    try {
        await work(new Client({ connection: link.connection, namespace: link.namespace }));
    }
    finally {
        await link.close();
    }
}
async function dev(root, flags) {
    // The default sandbox uses just-bash, which has no process isolation, only when this is set.
    process.env[TEVE_DEV_ENV_FLAG] = "1";
    // The server signs each caller's address with this, so that eve's `localDev()` can refuse a caller on another machine.
    process.env[DEVELOPMENT_WORKFLOW_SECRET_ENV] ??= randomBytes(32).toString("base64url");
    const registry = await loadRegistry(root);
    const config = await loadConfig(root);
    const agent = pickAgent(registry.names(), flags.agent);
    const link = (await connectFromEnv()) ?? (await connectLocal(root, { start: true }));
    const devArtifacts = config.toolArtifacts === undefined ? localToolArtifactStore(path.join(root, ".teve", "artifacts")) : undefined;
    const toolArtifacts = config.toolArtifacts ?? (devArtifacts === undefined ? undefined : {
        project: path.basename(root) || "teve-dev",
        store: devArtifacts,
    });
    try {
        await withLink(link, async (client) => {
            const worker = await createTeveWorker({
                root,
                registry,
                connection: link.connection,
                namespace: link.namespace,
                ...(toolArtifacts !== undefined && { toolArtifacts }),
            });
            const running = worker.run();
            console.log(dim(link.description));
            console.log(describe(registry).join("\n"));
            const stopChannels = await serveProjectChannels(registry, client, config.taskQueue, agent);
            console.log();
            const chat = createChat(client, {
                agent,
                session: flags.session ?? "dev",
                taskQueue: config.taskQueue ?? DEFAULT_TASK_QUEUE,
            });
            registry.log = chat.notify;
            const stopWatching = watchAgents(root, registry, chat.notify);
            await Promise.race([chat.run(), running]);
            stopWatching();
            stopChannels();
            if (worker.getState() === "RUNNING")
                worker.shutdown();
            await running;
        });
    }
    finally {
        devArtifacts?.close();
    }
}
async function start(root) {
    const registry = await loadRegistry(root);
    await registry.prepareSandboxes();
    const config = await loadConfig(root);
    const link = await connectFromEnv(config.temporal);
    if (!link)
        throw new Error("Set `temporal` in teve.config.ts, or TEMPORAL_ADDRESS, to the Temporal server this worker serves.");
    await withLink(link, async (client) => {
        const worker = await createTeveWorker({ root, registry, connection: link.connection, namespace: link.namespace });
        console.log(`${link.description}\n${describe(registry).join("\n")}`);
        const synced = await syncSchedules({ registry, client, ...(config.taskQueue !== undefined && { taskQueue: config.taskQueue }) });
        for (const [change, ids] of Object.entries(synced)) {
            if (ids.length > 0)
                console.log(dim(`Schedules ${change}: ${ids.join(", ")}`));
        }
        const stopChannels = await serveProjectChannels(registry, client, config.taskQueue);
        await worker.run().finally(stopChannels);
    });
}
async function deploy(root, flags) {
    const registry = await loadRegistry(root);
    const config = await loadConfig(root);
    console.log(describe(registry).join("\n"));
    const written = prepareDeploy(root);
    if (written.length > 0)
        console.log(dim(`Wrote ${written.join(", ")}`));
    if (registry.names().some((name) => registry.get(name).channels.size > 0)) {
        console.log(styleText("yellow", "A Daemon accepts no inbound traffic, so no platform can reach this project's channel routes on Vercel."));
    }
    console.log([
        `Vercel runs the worker as the daemon "${DAEMON_NAME}". It reads these Production variables from the Vercel project:`,
        config.temporal
            ? `  TEMPORAL_API_KEY for the namespace ${config.temporal}`
            : "  TEMPORAL_ADDRESS, TEMPORAL_NAMESPACE and TEMPORAL_API_KEY",
        config.provider ? "  The API key of the provider in teve.config.ts" : "  AI_GATEWAY_API_KEY",
        ...(registry.names().some((name) => registry.get(name).manifest.harness === "claude-code")
            ? ["  CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY, for the agents on the Claude Code harness"]
            : []),
        "",
    ].join("\n"));
    await runVercelDeploy(root, flags);
    if (config.temporal)
        console.log(`\nChat with the deployed agent: teve chat --remote`);
}
async function chat(root, flags) {
    const config = await loadConfig(root);
    const agent = pickAgent(findProject(root).agents.map((location) => location.name), flags.agent);
    const link = flags.remote
        ? await connectFromEnv(config.temporal)
        : ((await connectFromEnv()) ?? (await connectLocal(root, { start: false })));
    if (!link)
        throw new Error("--remote needs `temporal` in teve.config.ts, or TEMPORAL_ADDRESS.");
    await withLink(link, async (client) => {
        console.log(dim(link.description));
        await createChat(client, {
            agent,
            session: flags.session ?? "dev",
            taskQueue: config.taskQueue ?? DEFAULT_TASK_QUEUE,
        }).run();
    });
}
async function info(root) {
    const registry = new AgentRegistry(root);
    const errors = await registry.load();
    console.log(describe(registry).join("\n"));
    if (errors.length > 0)
        throw new Error(errors.join("\n"));
}
function init(target) {
    if (target === undefined)
        throw new Error("Name the directory: `teve init my-agent`, or `teve init .` for this directory.");
    const root = path.resolve(target);
    const manager = packageManager(root);
    const written = scaffold(root, manager);
    if (written.length > 0)
        console.log(dim(`Wrote ${written.join(", ")}`));
    installTeve(root, manager);
    const cd = path.relative(process.cwd(), root);
    console.log([
        "",
        "Next:",
        ...(cd === "" ? [] : [`  cd ${cd}`]),
        ...(written.includes(STARTER_AGENT) ? ["  Put your AI Gateway key in .env.local: AI_GATEWAY_API_KEY=..."] : []),
        `  ${{ npm: "npx", pnpm: "pnpm", yarn: "yarn", bun: "bunx" }[manager]} teve dev`,
    ].join("\n"));
}
async function main() {
    const { values, positionals } = parseArgs({
        allowPositionals: true,
        options: {
            agent: { type: "string" },
            session: { type: "string" },
            remote: { type: "boolean" },
            yes: { type: "boolean", short: "y" },
            help: { type: "boolean", short: "h" },
        },
    });
    const root = process.cwd();
    [".env.local", ".env"]
        .map((name) => path.join(root, name))
        .filter((file) => existsSync(file))
        .forEach((file) => process.loadEnvFile(file));
    const command = values.help ? undefined : positionals[0];
    Runtime.install({ logger: new DefaultLogger(command === "start" ? "INFO" : "ERROR") });
    if (command === "init")
        return init(positionals[1]);
    if (command === "dev")
        return dev(root, values);
    if (command === "start")
        return start(root);
    if (command === "deploy")
        return deploy(root, values);
    if (command === "chat")
        return chat(root, values);
    if (command === "info")
        return info(root);
    console.log(USAGE);
    process.exitCode = values.help || command === undefined ? 0 : 1;
}
main().catch((error) => {
    console.error(styleText("red", error instanceof Error ? error.message : String(error)));
    process.exit(1);
});
