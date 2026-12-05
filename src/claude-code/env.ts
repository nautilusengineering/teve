// Adapted from vercel-labs/durable-harness@5440b9daf1c3, packages/harness-claude-code/src/env.ts.
// Copyright 2026 Vercel Inc. Apache-2.0; see src/vendor/durable-harness/LICENSE.
import { MAX_TOOL_RESULT_CHARS } from "../types.js";
import type { ClaudeCredential } from "./credentials.js";

export function nativeModelId(model: string): string {
  const match = /^anthropic\/(claude-[a-z]+-[0-9.]+)$/.exec(model);
  return match?.[1] === undefined ? model : match[1].replace(/\./g, "-");
}

export const PLAN_TOKEN = "CLAUDE_CODE_OAUTH_TOKEN";

/** The credentials of the Claude API. Claude Code prefers either one to a plan token. */
const API_CREDENTIALS = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"];

const PASSED = ["ANTHROPIC_BASE_URL", "ANTHROPIC_CUSTOM_HEADERS", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "NODE_EXTRA_CA_CERTS"];

type Environment = Record<string, string | undefined>;

export function credentialEnv(source: Environment, credential: ClaudeCredential): Environment {
  const environment: Environment = { ...source };
  for (const name of [PLAN_TOKEN, ...API_CREDENTIALS]) delete environment[name];
  if ("token" in credential) return { ...environment, [PLAN_TOKEN]: credential.token };
  const { key, authToken, baseUrl } = credential.api;
  return {
    ...environment,
    ...(key && { ANTHROPIC_API_KEY: key }),
    ...(authToken && { ANTHROPIC_AUTH_TOKEN: authToken }),
    ...(baseUrl && { ANTHROPIC_BASE_URL: baseUrl }),
  };
}

/** `MAX_TOOL_RESULT_CHARS` as tokens, with generous headroom so MCP never spills before `claudeToolText`. */
const MAX_TOOL_RESULT_TOKENS = Math.max(25_000, MAX_TOOL_RESULT_CHARS);

export function credentialProblem(source: Environment = process.env): string | undefined {
  if ([PLAN_TOKEN, ...API_CREDENTIALS].some((name) => source[name])) return undefined;
  return `An agent with \`harness: "claude-code"\` needs a credential in the worker's environment. Set ${PLAN_TOKEN} to the token that \`claude setup-token\` prints, or set ANTHROPIC_API_KEY.`;
}

export interface ClaudeEnvOptions {
  home: string;
  configDir: string;
}

/**
 * Isolate each turn's HOME and credential. Claude Code prefers API keys over plan tokens, so exposing
 * both can bill the wrong account.
 */
export function claudeEnv(options: ClaudeEnvOptions, source: Environment = process.env): Record<string, string> {
  const credentials = source[PLAN_TOKEN] ? [PLAN_TOKEN] : API_CREDENTIALS;
  const env: Record<string, string> = {};
  for (const name of [...credentials, ...PASSED]) {
    const value = source[name];
    if (value) env[name] = value;
  }
  return {
    ...env,
    PATH: source.PATH ?? "",
    HOME: options.home,
    TMPDIR: options.home,
    CLAUDE_CONFIG_DIR: options.configDir,
    DISABLE_AUTOUPDATER: "1",
    DISABLE_TELEMETRY: "1",
    DISABLE_ERROR_REPORTING: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
    CLAUDE_CODE_DISABLE_MCP_TASK_BACKGROUND: "1",
    CLAUDE_CODE_DISABLE_CRON: "1",
    CLAUDE_CODE_DISABLE_WORKFLOWS: "1",
    CLAUDE_CODE_DISABLE_FILE_CHECKPOINTING: "1",
    CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS: "1",
    MAX_MCP_OUTPUT_TOKENS: String(MAX_TOOL_RESULT_TOKENS),
  };
}
