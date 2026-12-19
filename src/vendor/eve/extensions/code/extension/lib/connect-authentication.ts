// Copied from vercel/eve@5f2d01710af1, packages/eve-code/extension/lib/connect-authentication.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import {
  ConnectError,
  ConnectorInstallationRequiredError,
  getToken,
  type ConnectTokenParams,
} from "@vercel/connect";
import type { SandboxSession } from "@nautilusengineering/teve/sandbox";

import extension from "../extension.js";
import { authenticateVercel } from "./credentials.js";

type ExtensionConfig = typeof extension.config;
type GetToken = typeof getToken;

export async function authenticateTurn(
  config: ExtensionConfig,
  getSandbox: () => Promise<SandboxSession>,
  getConnectToken: GetToken = getToken,
): Promise<void> {
  if (config.vercel === undefined) return;
  const sandbox = await getSandbox();

  const token = await resolveToken(
    config.vercel.connector,
    { subject: { type: "app" } },
    getConnectToken,
  );
  await authenticateVercel(sandbox, {
    token,
    delivery: config.vercel.delivery,
    broker: config.broker,
  });
}

async function resolveToken(
  connector: string,
  params: ConnectTokenParams,
  getConnectToken: GetToken,
): Promise<string> {
  try {
    const token = await getConnectToken(connector, params);
    if (token.length === 0) throw new Error("Connect returned an empty token");
    return token;
  } catch (error) {
    const kind =
      error instanceof ConnectorInstallationRequiredError
        ? "connector installation is required"
        : error instanceof ConnectError
          ? "Connect rejected the token request"
          : "Connect token request failed";
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${kind} for ${JSON.stringify(connector)}: ${detail}`, { cause: error });
  }
}
