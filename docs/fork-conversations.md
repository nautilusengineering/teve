# Fork a conversation into a new thread

Read the calling tool's model input with `await ctx.messages()`. Copy the user and
assistant text you want the fork to see, and send it as `history` to your
channel. This example keeps the last three messages and checks that the
source is on the same channel.

```ts
import { defineTool } from "@nautilusengineering/teve";
import threads from "../channels/threads.js";

export default defineTool({
  description: "Continue the recent conversation in a new thread.",
  inputSchema: { type: "object" },
  retries: 1,
  async execute(_input, ctx) {
    const { kind, metadata } = ctx.channel;
    if (kind !== "channel:threads" || typeof metadata.group !== "string") {
      return { forked: false };
    }
    const history = (await ctx.messages()).slice(-3).flatMap(({ role, content }) => {
      if (role !== "user" && role !== "assistant") return [];
      const text = typeof content === "string"
        ? content
        : content.flatMap((part) => part.type === "text" ? [part.text] : []).join("");
      return text === "" ? [] : [{ role, text }];
    });
    const delivery = await ctx.to(threads, { group: metadata.group }).send(
      "Continue this conversation here.",
      { auth: ctx.session.auth.current, history, idempotencyKey: `${ctx.session.id}:${ctx.callId}` },
    );
    return { forked: true, sessionId: delivery.sessionId };
  },
});
```

The channel's `receive` hook maps the group and idempotency key to a new
thread address scoped to the verified tenant. Retries use the same address
and delivery key. The source and fork then take replies on their respective
addresses. Authorize access to each address on inbound requests, and only
copy history into a destination where its readers are allowed to see it.

See [channel handoff](./channel-handoff.md) for the send options and limits.
