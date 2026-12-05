import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { limitWindows } from "./credentials.js";
import { claudeEnv, PLAN_TOKEN } from "./env.js";
import { loadSdk } from "./turn.js";
const CHECK_MODEL = "claude-haiku-5-5";
const CHECK_TIMEOUT_MS = 60_000;
/**
 * Checks a token from `claude setup-token` with one short request in Claude
 * Code, and returns what Claude Code reported about the plan's limits. A
 * token cannot read the plan's usage by itself, so a request is the only way.
 */
export async function checkClaudeCredential(token, options = {}) {
    const sdk = await (options.sdk ?? loadSdk)();
    const home = await mkdtemp(join(tmpdir(), "teve-claude-check-"));
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), CHECK_TIMEOUT_MS);
    const windows = {};
    let status;
    let ended;
    const end = new Promise((resolve) => {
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
        let result;
        try {
            for await (const message of query) {
                if (message.type === "rate_limit_event" && message.rate_limit_info !== undefined) {
                    status = message.rate_limit_info.status;
                    Object.assign(windows, limitWindows(message.rate_limit_info));
                }
                else if (message.type === "result") {
                    result = message;
                    ended();
                }
            }
        }
        finally {
            ended();
            query.close?.();
        }
        if (abort.signal.aborted && result === undefined)
            return { ok: false, error: "Claude Code did not answer within a minute.", windows };
        if (result?.subtype === "success" && !result.is_error)
            return { ok: true, ...(status !== undefined && { status }), windows };
        const error = result?.errors?.join("; ") || result?.result || "Claude Code refused the token.";
        return { ok: false, error, ...(status !== undefined && { status }), windows };
    }
    catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error), windows };
    }
    finally {
        clearTimeout(timer);
        await rm(home, { recursive: true, force: true }).catch(() => undefined);
    }
}
