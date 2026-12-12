# Approve MCP operations

The native harness accepts an `approval` policy on `defineMcpClientConnection`. The policy sees the fully qualified tool name, validated input, and any annotations returned by the server. A policy on the agent or parent agent also applies. A denial takes precedence over a request for human approval, which takes precedence over an automatic approval.

For example, a connection file named `connections/tracker.ts` can allow a known read operation, ask before creating an issue, and deny everything else.

```ts
import { defineMcpClientConnection } from "@nautilusengineering/teve/connections";

export default defineMcpClientConnection({
  url: "https://tracker.example.com/mcp",
  description: "Project issues",
  approval: {
    request: ({ toolName, toolAnnotations }) => {
      if (toolName === "tracker__list_issues" && toolAnnotations?.readOnlyHint === true) return "approved";
      if (toolName === "tracker__create_issue") return "user-approval";
      return "denied";
    },
    prompt: ({ input }) => `Create issue "${String(input.title)}"?`,
    timeout: "30 minutes",
  },
});
```

Treat annotations as untrusted server hints. Decide which operations to permit using your own policy. Explicit sign-in and catalog search stay separate from consent to run an operation.

## What the caller sees

1. The model calls `teve__tool`. The session identifies the actual operation in its events. The worker may ask the requester to sign in so it can list the tools available to that person.
2. The worker applies connection filters, looks up the tool, and checks its input schema before asking for a decision. A request that needs a person uses the normal session approval flow and requires an identified caller and a channel that supports approvals.
3. After approval, the worker checks the listing and input again. A changed operation or missing permission prevents dispatch. A custom `approval.response` can allow a separate reviewer. The requester's credentials still authorize the MCP call.

If a protected connection name overlaps a generated deferred tool, teve rejects the ambiguous call before either operation runs. Rename the connection to resolve the conflict.

Update every worker before enabling these policies. Sessions whose recorded catalog predates this feature use the earlier dispatch path. Reissue a refused call on a new turn after the rollout. Claude Code does not support connection approvals.
