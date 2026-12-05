import { createMemoryState } from "@chat-adapter/state-memory";
import { chatSdkChannel, messageContentOf } from "@nautilusengineering/teve/channels/chat-sdk";
import { createTestAdapter } from "../../../lib/chat-adapter.js";

export const { bot, channel, send } = chatSdkChannel({
  userName: "teve",
  adapters: { plan: createTestAdapter("plan").adapter },
  state: createMemoryState(),
});

const sender = (userId: string) => ({
  attributes: {},
  authenticator: "test",
  principalId: userId,
  principalType: "user",
});

bot.onNewMention(async (thread, message) => {
  await thread.subscribe();
  await send(messageContentOf(message), { thread, idempotencyKey: message.id, auth: sender(message.author.userId) });
});

bot.onSubscribedMessage(async (thread, message) => {
  await send(messageContentOf(message), { thread, idempotencyKey: message.id, auth: sender(message.author.userId) });
});

export default channel;
