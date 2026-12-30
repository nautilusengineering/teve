# Hand off to another channel

A route handler or a tool can call `ctx.to(channel, target).send(message, options)`.
Import the destination channel from the same agent's `channels/` directory. Its
`receive({ message, target, ...send }, { from })` hook chooses an address and
can forward the options with `from(address).send(message, send)`. The returned
delivery includes `sessionId`, `deliveryId`, `result()`, and `stream()`. A
channel can add fields to its delivery.

Pass `auth` explicitly. A route can derive a service or user identity from a
verified inbound request. A root tool can pass `ctx.session.auth.current` or
`null`. The runtime checks the full caller identity and prevents a delegated
tool from launching a session that outlives the delegation. Verify whether
the caller can use the destination in the destination's routing code.

The options also include `context`, `history`, `metadata`, `outputSchema`,
`title`, `turnPolicy`, and `idempotencyKey`. Plain-text history comes before
context and the new message in the destination prompt. Metadata is available on
the delivery stream's `turn.started` event. A handoff with the default steering
policy queues behind a different caller's turn. An explicit
`{ mode: "steer", principal: "retain" }` lets the message join that turn under
the destination's normal permission checks.

Use `ctx.step()` to send from a workflow tool. Pass
`${ctx.session.id}:${ctx.callId}` as the idempotency key and have the receiver
derive new addresses from it when a retry needs the same thread. Each attempt
can run the channel's `receive()` code. Temporal deduplicates accepted updates
at the same workflow ID. The serialized update payload has a 1 MiB limit.

Native tools can read `ctx.messages`, the model step's input in order including
context and prior tool results. System messages and the reply requesting the
tool are excluded. The activity gets this snapshot with its tool input. Access
throws if the snapshot would exceed 1 MiB. Claude Code runs its own model loop
and currently provides an empty message snapshot.
