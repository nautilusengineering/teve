# Next.js App Router

Serve the eve session API from your Next.js project with `@nautilusengineering/teve/next`. The route talks to Temporal through your application's client. Run the agent on a worker that polls the same namespace and task queue. The worker needs no HTTP listener. The web app needs no copy of the agent directory, model configuration or worker runtime.

## Mount the route

For an agent called `support`, create `app/api/support/eve/v1/[...path]/route.ts`. Use the Node.js runtime. The example imports your application's authentication, session storage and Temporal client.

```ts
import { createTeveRouteHandlers } from "@nautilusengineering/teve/next";
import { getTemporalClient, requireMember, sessions } from "@/lib/server";

export const runtime = "nodejs";

export const { GET, HEAD, POST } = createTeveRouteHandlers({
  agent: "support",
  taskQueue: "support",
  client: getTemporalClient,
  basePath: "/api/support",
  async auth(request) {
    const member = await requireMember(request);
    if (!member) return null;
    return {
      authenticator: "app",
      principalType: "user",
      principalId: member.id,
      attributes: { team: member.teamId },
    };
  },
  sessions: {
    async create({ sessionId, caller }) {
      await sessions.insert({ sessionId, user: caller.principalId, team: caller.attributes.team });
    },
    async canAccess({ sessionId, caller }) {
      return sessions.owns({ sessionId, user: caller.principalId, team: caller.attributes.team });
    },
  },
});
```

Set `baseUrl: "/api/support"` on [the React client](./reference.md#http-channel). The client adds `/eve/v1` to that path. To serve the default path, omit `basePath` and use `app/eve/v1/[...path]/route.ts`. Mount each agent at a separate path.

Pass a connected Temporal client or a function that returns one, synchronously or asynchronously. Reuse the connection across requests. Configure the same data converter as the worker when using external payload storage.

## Session ownership

- `auth` runs on every session request. Verify the current user and tenant on the server. Anonymous access is rejected. The public health endpoint only reports that the route is reachable.
- `sessions.create` reserves the generated ID after the request passes validation and before starting the workflow. Store ownership durably so another instance can serve the next request. Throw to stop creation. If Temporal fails to acknowledge a start, reconcile the reservation against the workflow before removing it.
- `sessions.canAccess` must return true for each existing session request, including reads, decisions and cancellation. Child streams check the parent session first. A missing or inaccessible session returns the same inactive-session response. Use the supplied request to enforce additional policies such as keeping tool results behind a server action. For [forwarded remote sessions](remote-agents.md#trusting-a-forwarded-principal), `sessions.create` also receives the accepted `forwardedPrincipal` so you can grant its users direct access.
- Keep application protections for cookie-authenticated mutations. POST requests that supply a different Origin are rejected. A reverse proxy must preserve the request's public origin.

The handler uses the [existing eve channel protocol](./reference.md#http-channel), including `onMessage`, `turnPolicy` and the explicit `allowClientTools` opt-in for caller-provided tools. Pass these options to the handler. The Next.js process does not load channel files from the worker. Only enable client tools for inputs and results you trust the caller to supply.

## Streaming

Keep the route uncached and forward response bytes as they arrive. The worker continues a turn if the HTTP connection closes. A client can reconnect at the last stream position. Use the cancellation endpoint to stop the turn itself.
