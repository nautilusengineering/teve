# Remote agents

A remote agent runs as its own deployment and exposes Eve's session API. Define a remote specialist in `agent/subagents/<name>.ts`. The filename becomes the tool name.

```ts
import { defineRemoteAgent } from "@nautilusengineering/teve";
import { httpBasic } from "@nautilusengineering/teve/agents/auth";

export default defineRemoteAgent({
  description: "Check shipment status.",
  url: () => process.env.SHIPPING_AGENT_URL!,
  auth: httpBasic({ username: "shipping-router", password: () => process.env.SHIPPING_AGENT_TOKEN! }),
  forwardPrincipal: true,
});
```

| Option | Behavior |
| --- | --- |
| `description` | Describes when the parent should delegate. |
| `url` | Authored HTTP or HTTPS base URL, including any mount prefix. It can be a string or a sync or async function. |
| `path` | Overrides `/eve/v1/session` for session creation. Follow-ups, streams, and controls use the standard routes on the same base URL. |
| `auth` | Async function that returns `{ headers }` for each request. `bearer`, `httpBasic`, and `vercelOidc` are available from `@nautilusengineering/teve/agents/auth`. |
| `headers` | A static map of string headers or a sync or async function. Auth headers take precedence. |
| `forwardPrincipal` | Defaults to `false`. When enabled, the create request includes the current and initiator identities. Follow-ups send the current identity. |
| `tool` | Defaults to `true`. Use `false` for dispatch only from authored workflow tools. |

The model calls the specialist with `{ message, taskId? }`. Include the full request in the message. The remote session has its own conversation. After its reply, use the same `taskId` with the same tool to continue it. Each remote task handles one outstanding message at a time. Workflow tools can also request a structured result.

## Trusting a forwarded principal

The receiving deployment authenticates the caller using its channel's `auth` policy. Its `trustedForwarders` function then receives the verified caller and the asserted principals. Return `true` only for deployments and identities you intend to trust. Forwarded identities carry an `eve:forwarded-by` attribute set by the receiving channel. The receiver rejects the assertion with HTTP 403 when the policy denies it or is absent.

```ts
import { eveChannel } from "@nautilusengineering/teve/channels/eve";
import { httpBasic } from "@nautilusengineering/teve/channels/auth";

export default eveChannel({
  auth: httpBasic({ username: "shipping-router", password: process.env.SHIPPING_AGENT_TOKEN! }),
  trustedForwarders: (caller, assertion) =>
    caller.principalId === "shipping-router" &&
    assertion.principal?.current.attributes.tenant === "shipping" &&
    assertion.principal.initiator.attributes.tenant === "shipping",
});
```

The receiving session records its forwarding deployment, current user, and initiator at creation. A deployment can read the stream and use the cancellation and end routes. When it sends a message or an answer on that session, it must assert a recorded user. The receiver checks the user's tenant attributes as part of the match. An approval or question answer uses that verified user. For each message, the channel's `onMessage` hook receives the accepted caller.

With `createTeveRouteHandlers`, `sessions.create` receives the verified caller and the optional `forwardedPrincipal` with the current and initiator identities. Store those users if they need direct access through your application. `sessions.canAccess` continues to authorize the request's caller and can explicitly grant access to another direct caller. It cannot authorize a forwarding deployment to assert a different user for a recorded session. Start fresh remote sessions when upgrading from a version that did not record forwarded ownership.

## Recovery and differences from Eve

The parent records the remote admission receipt once and follows the authenticated event stream in a heartbeating Temporal activity. If the worker restarts, a new activity attempt resumes from the saved cursor and delivery ID. The activity correlates the reply with that delivery.

Each new remote task derives an `operationId` from its parent workflow lineage and task ID. On the standard session path, the parent first probes teve's authenticated operations endpoint. When the receiver confirms a scope, the parent can make up to three create attempts there. A lost response, HTTP 5xx, or an invalid receipt can trigger another attempt. The retry endpoint requires the same verified deployment scope. It also scopes the receipt by the forwarded current user and initiator, and reuses the original session and delivery even if that session has already ended. Serve that endpoint from one logical Temporal receiver throughout the retry window.

For other receivers and custom paths, an ambiguous create returns an unknown outcome after one potentially accepted request. If an anonymous or older receiver explicitly rejects `operationId` before admission, the parent sends an ordinary create once.

The worker resolves the authored URL and credentials itself. It refuses redirects and refuses to use existing session coordinates if the resolved destination changes. Workflow history holds the session and delivery IDs, a destination digest, and the result. Request credentials stay on the worker. Cancelling a task attempts to cancel its remote turn and end the session. Clearing or ending the parent retires its remote sessions.

The parent emits task lifecycle and call result events. Remote child stream relay, callbacks and their protocol negotiation, remote interaction forwarding, and cross-deployment tracing are outside the HTTP task path. Remote runtime URLs can read configuration. Deferred remote tools and session-dependent `defineDynamic` HTTP definitions are unavailable.

For two workers in the same Temporal namespace, `defineQueueAgent` takes `{ description, agent, taskQueue, authorize, tool? }`. Its `agent` is an internal specialist name on that queue and `authorize` receives the identified parent caller. See [managed tasks](reference.md#subagents-and-tasks) for local task limits.
