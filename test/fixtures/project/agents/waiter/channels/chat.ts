import { createMemoryState } from "@chat-adapter/state-memory";
import { chatSdkChannel, messageContentOf } from "@nautilusengineering/teve/channels/chat-sdk";
import { createTestAdapter } from "../../../lib/chat-adapter.js";

const budgetAuth = (thread: string | undefined, user: string) =>
  thread?.includes("budget") ? { authenticator: "chat-test", principalType: "user", principalId: user, attributes: {} } : null;

export const { bot, channel, send } = chatSdkChannel({
  userName: "teve",
  adapters: { test: createTestAdapter().adapter },
  state: createMemoryState(),
  resolveInputAuth: (event) => budgetAuth(event.thread?.id, event.user.userId),
});

bot.onNewMention(async (thread, message) => {
  await thread.subscribe();
  await send(messageContentOf(message), { thread, idempotencyKey: message.id, auth: budgetAuth(thread.id, message.author.userId) });
});

bot.onSubscribedMessage(async (thread, message) => {
  await send(messageContentOf(message), { thread, idempotencyKey: message.id, auth: budgetAuth(thread.id, message.author.userId) });
});

export default channel;
