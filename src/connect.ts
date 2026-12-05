import { accessSync, constants, mkdirSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { type ClientConnectConfig, loadClientConnectConfig } from "@temporalio/envconfig";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { NativeConnection } from "@temporalio/worker";

export interface TemporalLink {
  connection: NativeConnection;
  namespace: string;
  description: string;
  close(): Promise<void>;
}

const LOCAL_PORT = 7233;

const CLOUD_NAMESPACE = /^[a-z0-9][a-z0-9-]*\.[a-z0-9]+$/;

export function cloudConnectConfig(namespace: string, env: NodeJS.ProcessEnv = process.env): ClientConnectConfig {
  if (!CLOUD_NAMESPACE.test(namespace)) {
    throw new Error(
      `"${namespace}" is not a Temporal Cloud namespace. Write \`temporal\` in teve.config.ts as <namespace>.<account>, such as "my-agents.a1b2c". For any other server, set TEMPORAL_ADDRESS.`
    );
  }
  const variables = Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  const config = loadClientConnectConfig({
    disableFile: true,
    overrideEnvVars: { ...variables, TEMPORAL_ADDRESS: `${namespace}.tmprl.cloud:7233`, TEMPORAL_NAMESPACE: namespace },
  });
  const { apiKey, tls } = config.connectionOptions;
  if (apiKey === undefined && (typeof tls !== "object" || tls?.clientCertPair === undefined)) {
    throw new Error(
      `Set TEMPORAL_API_KEY to connect to the Temporal Cloud namespace ${namespace}. For a namespace that uses mTLS, set TEMPORAL_TLS_CLIENT_CERT_DATA and TEMPORAL_TLS_CLIENT_KEY_DATA.`
    );
  }
  return config;
}

export async function connectFromEnv(cloudNamespace?: string): Promise<TemporalLink | undefined> {
  if (!process.env.TEMPORAL_ADDRESS && cloudNamespace === undefined) return undefined;
  const config =
    process.env.TEMPORAL_ADDRESS || cloudNamespace === undefined
      ? loadClientConnectConfig({ disableFile: true })
      : cloudConnectConfig(cloudNamespace);
  const connection = await NativeConnection.connect(config.connectionOptions);
  const namespace = config.namespace ?? "default";
  return {
    connection,
    namespace,
    description: `Temporal at ${config.connectionOptions.address}, namespace ${namespace}`,
    close: () => connection.close(),
  };
}

const isListening = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    const settle = (open: boolean) => {
      socket.destroy();
      resolve(open);
    };
    socket.once("connect", () => settle(true));
    socket.once("error", () => settle(false));
    socket.setTimeout(500, () => settle(false));
  });

export function temporalCliPath(): string | undefined {
  return (process.env.PATH ?? "")
    .split(path.delimiter)
    .map((dir) => path.join(dir, "temporal"))
    .find((file) => {
      try {
        accessSync(file, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
}

export async function connectLocal(root: string, options: { start: boolean }): Promise<TemporalLink> {
  if (await isListening(LOCAL_PORT)) {
    const connection = await NativeConnection.connect({ address: `127.0.0.1:${LOCAL_PORT}` });
    return {
      connection,
      namespace: "default",
      description: `Temporal dev server already running on localhost:${LOCAL_PORT}`,
      close: () => connection.close(),
    };
  }

  if (!options.start) {
    throw new Error(`No Temporal server on localhost:${LOCAL_PORT}. Run "teve dev", or set TEMPORAL_ADDRESS.`);
  }

  mkdirSync(path.join(root, ".teve"), { recursive: true });
  const cli = temporalCliPath();
  const environment = await TestWorkflowEnvironment.createLocal({
    server: {
      executable: cli ? { type: "existing-path", path: cli } : { type: "cached-download" },
      ip: "127.0.0.1",
      port: LOCAL_PORT,
      ui: true,
      dbFilename: path.join(root, ".teve", "temporal.db"),
    },
  });
  return {
    connection: environment.nativeConnection,
    namespace: "default",
    description: `Temporal dev server started on localhost:${LOCAL_PORT} (UI at http://localhost:${LOCAL_PORT + 1000})`,
    close: () => environment.teardown(),
  };
}
