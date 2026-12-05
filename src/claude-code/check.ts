import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ClaudeCredentialCheck, type ClaudeLimitWindow, limitWindows, type RateLimitInfo } from "./credentials.js";
import { claudeEnv, PLAN_TOKEN } from "./env.js";
import { type ClaudeSdk, loadSdk } from "./turn.js";

const CHECK_MODEL = "claude-haiku-5-5";
const CHECK_TIMEOUT_MS = 60_000;

/**
 * Checks a token from `claude setup-token` with one short request in Claude
 * Code, and returns what Claude Code reported about the plan's limits. A
 * token cannot read the plan's usage by itself, so a request is the only way.
 */
export async function checkClaudeCredential(
  token: string,
  options: { sdk?: () => Promise<ClaudeSdk>; env?: Record<string, string | undefined> } = {}
): Promise<ClaudeCredentialCheck> {
  const sdk = await (options.sdk ?? loadSdk)();
  const home = await mkdtemp(join(tmpdir(), "teve-claude-check-"));
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), CHECK_TIMEOUT_MS);
  const windows: Record<string, ClaudeLimitWindow> = {};
  let status: string | undefined;
  let ended!: () => void;
  const end = new Promise<void>((resolve) => {
    ended = resolve;
  });
  async function* prompt() {
    yield { type: "user", message: { role: "user", content: "Reply with the single word OK." }, parent_tool_use_id: null };
    await end;
  }
  try {
    const query = sdk.query({
      prompt: prompt(),
      options: {
        model: CHECK_MODEL,
        cwd: home,
        env: claudeEnv({ home, configDir: join(home, "config") }, { ...(options.env ?? process.env), [PLAN_TOKEN]: token }),
        tools: [],
        settingSources: [],
        persistSession: false,
        maxTurns: 1,
        abortController: abort,
      },
    });
    let result: { subtype?: string; is_error?: boolean; result?: string; errors?: string[] } | undefined;
    try {
      for await (const message of query as AsyncIterable<{ type: string; rate_limit_info?: RateLimitInfo }>) {
        if (message.type === "rate_limit_event" && message.rate_limit_info !== undefined) {
          status = message.rate_limit_info.status;
          Object.assign(windows, limitWindows(message.rate_limit_info));
        } else if (message.type === "result") {
          result = message as typeof result;
          ended();
        }
      }
    } finally {
      ended();
      query.close?.();
    }
    if (abort.signal.aborted && result === undefined) return { ok: false, error: "Claude Code did not answer within a minute.", windows };
    if (result?.subtype === "success" && !result.is_error) return { ok: true, ...(status !== undefined && { status }), windows };
    const error = result?.errors?.join("; ") || result?.result || "Claude Code refused the token.";
    return { ok: false, error, ...(status !== undefined && { status }), windows };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), windows };
  } finally {
    clearTimeout(timer);
    await rm(home, { recursive: true, force: true }).catch(() => undefined);
  }
}
