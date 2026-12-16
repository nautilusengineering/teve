import type { SandboxConnection } from "../provider.js";
import type { SandboxSession } from "../../shared/sandbox-session.js";
/**
 * Tells agent-aware CLIs (such as `vercel`) that an automated agent runs
 * the command, so they skip interactive prompts. Providers apply it beneath
 * environment-level and per-call env so authors can override it.
 */
export declare const SANDBOX_AGENT_ENV: Readonly<Record<string, string>>;
export declare function createConnectionSession<Extensions extends object>(connection: SandboxConnection<Extensions>, cacheScope?: string): SandboxSession & Extensions;
