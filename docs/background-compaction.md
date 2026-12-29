# Background compaction

A [compaction](./reference.md#compaction) replaces older messages with a summary. By default, the turn waits while the model writes the summary. Set `backgroundThreshold` to write the summary beside the turn:

```ts
export default defineAgent({
	model: "anthropic/claude-sonnet-4.5",
	compaction: { threshold: 0.8, backgroundThreshold: 0.5 },
});
```

When the conversation passes `backgroundThreshold`, teve starts a summary of the conversation as it is then. The turn continues. When the conversation passes `threshold`, the summary replaces the messages that it covers. All later messages stay word for word, so the conversation is longer after this compaction than after one that starts at `threshold`.

- If the summary is not ready at `threshold`, the turn waits for it.
- If the summary failed, or if the conversation with the summary is more than half the context window, teve writes a new summary at `threshold`.
- If a clear or a failed turn changes the messages that the summary covers, teve drops the summary.
- A prepared summary stays with the session when the session continues as a new workflow run.

A background summary publishes no events until the session uses it. A session that never reaches `threshold` can pay for a summary that it does not use.

The Claude Code harness writes its own summaries and does not use `backgroundThreshold`.
