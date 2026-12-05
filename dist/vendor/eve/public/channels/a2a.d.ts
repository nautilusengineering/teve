import { type A2aAgentCardOptions } from "../../internal/a2a/agent-card.js";
import type { A2aFailure } from "../../internal/a2a/task-projection.js";
import { type AuthFn } from "./auth.js";
import { type UploadPolicyInput } from "./upload-policy.js";
import { type Channel } from "../../../../channels/shims/channel.js";
export type { A2aAgentCardOptions, A2aAgentSkill } from "../../internal/a2a/agent-card.js";
export type { A2aFailure } from "../../internal/a2a/task-projection.js";
/** Options for {@link a2aChannel}: who may call the agent, its route, and what its Agent Card advertises. */
export interface A2aChannelConfig {
    /**
     * Who may call the agent: an eve route-auth policy. Each A2A context belongs to the principal
     * that started it. Use `none()` for explicit public access, where every anonymous caller is one
     * principal and context and task IDs are the only thing keeping callers apart.
     */
    readonly auth: AuthFn<Request> | readonly AuthFn<Request>[];
    /** JSON-RPC endpoint path. @default "/eve/v1/a2a" */
    readonly route?: string;
    /**
     * Public origin advertised in the Agent Card, such as `https://agents.example.com`, when the
     * request's isn't it (for example behind a proxy that rewrites `Host`). The card's interface URL
     * is this origin plus `route`; set `route` to change the path.
     */
    readonly publicOrigin?: string;
    /** Agent Card fields to set or override. */
    readonly card?: A2aAgentCardOptions;
    /**
     * Longest a blocking `SendMessage` waits for a terminal or interrupted state before returning
     * the working task for the client to poll or subscribe to. Keep it under the host's request
     * timeout.
     * @default 25_000
     */
    readonly maxBlockingMs?: number;
    /**
     * Inbound file parts (`raw` and `url`). Media types outside the policy are refused with
     * `ContentTypeNotSupportedError`. @default 25 MB, any media type
     */
    readonly uploadPolicy?: UploadPolicyInput;
    /**
     * Whether a working task's status names the tool it is running. Turn it off to keep the
     * agent's tool names from callers, who then see the working state alone.
     * @default true
     */
    readonly toolActivity?: boolean;
    /**
     * The text a failed task's status shows the caller. It receives eve's error `code`, its whole
     * `message`, and the support `id` the server's logs carry it under; return what the caller may
     * see, such as a message with secrets scrubbed, or the whole message in development. One that
     * throws or returns an empty string gets the default.
     * @default The message's first line, at most 300 characters and without HTML, plus the id
     */
    readonly failureText?: (failure: A2aFailure) => string;
    /**
     * When a request that reached eve over plain HTTP is accepted. `"loopback"` accepts it only
     * from a loopback host, such as a local `eve dev`. `"forwarded-https"` also accepts it when
     * `X-Forwarded-Proto` says the client used HTTPS, for a proxy that terminates TLS and sets
     * the header itself; any client can send the header, so use it only when every request passes
     * through such a proxy. `"allow"` accepts it from any host, for a network kept private some
     * other way, such as calls between services in one cluster. The Host and Origin checks apply
     * either way.
     * @default "loopback"
     */
    readonly plainHttp?: "loopback" | "forwarded-https" | "allow";
}
/** The channel {@link a2aChannel} returns, which serves the agent over the A2A protocol. */
export type A2aChannel = Channel;
/** Well-known discovery path (RFC 8615) for an A2A Agent Card. */
export declare const A2A_AGENT_CARD_PATH = "/.well-known/agent-card.json";
/**
 * Publishes this agent as an A2A server: an Agent Card at `/.well-known/agent-card.json` and a
 * JSON-RPC endpoint at `route`. Each A2A context is one durable eve session bound to the
 * authenticated caller; each task is one turn of it.
 */
export declare function a2aChannel(input: A2aChannelConfig): A2aChannel;
