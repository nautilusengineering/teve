import { createMemoryState } from "@chat-adapter/state-memory";
import { chatSdkChannel, messageContentOf } from "@nautilusengineering/teve/channels/chat-sdk";
import { createTestAdapter } from "../../../lib/chat-adapter.js";

export const { bot, channel, send } = chatSdkChannel({
  userName: "teve",
  adapters: { test: createTestAdapter().adapter },
  state: createMemoryState(),
});

bot.onNewMention(async (thread, message) => {
  await thread.subscribe();
  await send(messageContentOf(message), { thread, idempotencyKey: message.id });
});

bot.onSubscribedMessage(async (thread, message) => {
  await send(messageContentOf(message), { thread, idempotencyKey: message.id });
});

export default channel;
