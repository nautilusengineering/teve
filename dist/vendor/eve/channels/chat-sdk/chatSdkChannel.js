// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/channels/chat-sdk/chatSdkChannel.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { startsReplyTurn } from "../../channel/reply-turn.js";
import { sessionTables } from "../../protocol/session-projection/session-view.js";
import { failureNotice } from "../../channel/reply.js";
import { callLabel, showsActivity } from "../../protocol/session-projection/ui-selectors.js";
import { contentPhase } from "../../protocol/session-events/catalog.js";
import { promptQueue } from "../../channel/prompt-queue.js";
import { INACTIVE_REQUEST_NOTICE, respondOrRetireInactivePrompt, } from "../../channel/inactive-prompt.js";
import { ContextContainer, contextStorage } from "../../../../sandbox/shims/context.js";
import { ContextKey } from "../../context/key.js";
import { EveAttachmentError } from "../../attachments/errors.js";
import { assertWithinLimit } from "../../attachments/limited-read.js";
import { createLogger } from "../../../../sandbox/shims/logging.js";
import { parseAnswers } from "../../shared/input.js";
import { Chat, Message, ThreadImpl } from "chat";
import { chatSdkSignIns } from "./authorization.js";
import { requestSettlementOf } from "../../channel/interaction-prompts.js";
import { settleSignIn, showSignIn } from "../../channel/sign-in.js";
import { parseChatSdkFileRef } from "../../attachments/chat-sdk-file-ref.js";
import { decodeInputAction, renderInteractions, renderRetiredInputRequest, } from "./input-actions.js";
import { reportUndeliveredReply, withUndeliveredReplyNote, } from "../../channel/undelivered-reply.js";
import { DEFAULT_UPLOAD_POLICY } from "../../channel/upload-policy.js";
import { applyStreamDelta, editChatSdkMessage, finalizeStream, ignoreNotImplemented, resetStream, } from "./stream.js";
import { defineChannel, GET, POST, } from "../../../../channels/shims/channel.js";
import { chatSdkInstrumentation } from "../../../../channels/shims/chat-sdk.js";
const log = createLogger("chat-sdk.channel");
const DEFAULT_ROUTE = "/eve/v1";
const DEFAULT_INPUT_ACTION_PREFIX = "eve_input:";
const DEFAULT_STREAMING_EDIT_INTERVAL_MS = 1_000;
const MAX_TYPING_STATUS = 80;
const SURFACE_NAME = "this chat";
const ActiveWebhookKey = new ContextKey("chat-sdk.active-webhook");
/**
 * Creates an eve channel backed by one Chat SDK runtime and its adapters.
 *
 * @example
 * ```ts
 * import { createSlackAdapter } from "@chat-adapter/slack";
 * import { createMemoryState } from "@chat-adapter/state-memory";
 * import { chatSdkChannel } from "eve/channels/chat-sdk";
 *
 * export const { bot, channel, send } = chatSdkChannel({
 *   userName: "acme",
 *   adapters: { slack: createSlackAdapter() },
 *   state: createMemoryState(),
 * });
 *
 * bot.onNewMention(async (thread, message) => {
 *   await send(message.text, { thread });
 * });
 * ```
 */
export function chatSdkChannel(config) {
    const bot = new Chat(config);
    const inputActionPrefix = config.inputActionPrefix ?? DEFAULT_INPUT_ACTION_PREFIX;
    const streaming = config.streaming ?? true;
    const streamingEditIntervalMs = config.streamingEditIntervalMs ?? DEFAULT_STREAMING_EDIT_INTERVAL_MS;
    const mergedEvents = {
        ...defaultEvents(inputActionPrefix),
        ...config.events,
    };
    bot.onAction(async (event) => {
        const response = decodeInputAction(event.actionId, inputActionPrefix, event.value);
        if (!response)
            return;
        const { thread } = event;
        if (!thread) {
            throw new Error("chatSdkChannel input actions require a thread on the Chat SDK action event.");
        }
        const auth = config.resolveInputAuth ? await config.resolveInputAuth(event) : null;
        const answer = await respondOrRetireInactivePrompt(() => bridgeRespond(bot, [response], { auth, thread: thread.toJSON() }, { responderName: chatSdkUserName(event.user) }), {
            retirePrompt: (label) => retireInputCard(thread, event.messageId, label),
        }, log);
        if (answer.outcome === "failed")
            throw answer.error;
        if (answer.outcome === "delivered")
            return;
        await Promise.all([
            answer.retirement,
            thread
                .postEphemeral(event.user, { markdown: INACTIVE_REQUEST_NOTICE }, { fallbackToDM: true })
                .catch((error) => log.error("inactive prompt notice failed", { error })),
        ]);
    });
    const channel = defineChannel({
        turnPolicy: config.turnPolicy,
        fetchFile: (url) => fetchAttachment(bot, url),
        state: initialState(),
        ...chatSdkInstrumentation,
        context(state) {
            return {
                bot,
                state,
                streaming,
                streamingEditIntervalMs,
                thread: threadFromState(bot, state),
            };
        },
        routes: adapterNames(config.adapters).flatMap((adapterName) => {
            const path = routeForAdapter(adapterName, config);
            const handler = async (request, args) => {
                const webhook = bot.webhooks[adapterName];
                const ctx = new ContextContainer();
                ctx.setVirtualContext(ActiveWebhookKey, { from: args.from });
                return contextStorage.run(ctx, () => webhook(request, {
                    ...config.webhook,
                    waitUntil(task) {
                        args.waitUntil(task);
                    },
                }));
            };
            return [GET(path, handler), POST(path, handler)];
        }),
        async receive({ message, target, ...send }, { from }) {
            const thread = serializeReceiveTarget(bot, target);
            const spaceUnknown = target.thread === undefined && bot.getAdapter(thread.adapterName).isDM === undefined;
            return from(thread.id).send(message, {
                ...send,
                state: { thread, ...(spaceUnknown && { spaceUnknown: true }) },
            });
        },
        deliver(payload, channel) {
            const sender = payload.auth !== undefined ? payload.auth : channel.session.auth.current;
            recordPrincipalUser(channel.state, sender, payload);
            recordPrincipalName(channel.state, sender, payload);
            recordLatestMessage(channel.state, payload);
            const answer = resolveInputAnswer(channel.state, payload);
            if (answer !== undefined)
                return { answers: parseAnswers([answer]), context: payload.context };
            return withUndeliveredReplyNote(channel.state, payload, SURFACE_NAME);
        },
        events: mergedEvents,
    });
    return {
        bot,
        channel,
        send(message, options) {
            return bridgeSend(bot, message, options);
        },
        respond(answers, options) {
            return bridgeRespond(bot, answers, options);
        },
    };
}
function defaultEvents(inputActionPrefix) {
    async function showPrompt(channel, request) {
        if (!channel.thread)
            return false;
        const posted = await channel.thread.post(renderInteractions([request], inputActionPrefix));
        if (!posted.id)
            return;
        channel.state.pendingInputCards = {
            ...channel.state.pendingInputCards,
            [posted.id]: { requests: [request], resolved: {} },
        };
    }
    async function clearAnsweredCards(event, channel) {
        const thread = channel.thread;
        if (!thread)
            return;
        for (const [messageId, card] of Object.entries(channel.state.pendingInputCards ?? {})) {
            const resolutions = event.resolutions.filter((resolution) => card.requests.some((request) => request.interactionId === resolution.interactionId));
            if (resolutions.length === 0)
                continue;
            const resolved = {
                ...card.resolved,
                ...Object.fromEntries(resolutions.map((resolution) => [resolution.interactionId, resolution])),
            };
            const { [messageId]: _, ...rest } = channel.state.pendingInputCards ?? {};
            channel.state.pendingInputCards = card.requests.every((request) => resolved[request.interactionId] !== undefined)
                ? rest
                : { ...rest, [messageId]: { requests: card.requests, resolved } };
            await editChatSdkMessage({
                message: renderInteractions(card.requests, inputActionPrefix, resolved, channel.state.namesByPrincipal),
                messageId,
                onError: (error) => {
                    log.warn("answered input card edit failed", { error, messageId });
                },
                state: channel.state,
                thread,
            });
        }
    }
    const prompts = promptQueue(showPrompt);
    return {
        async "turn.started"(event, { channel, view }) {
            channel.state.pendingToolCallMessage = null;
            resetStream(channel.state);
            if (startsReplyTurn(event, view))
                return;
            await safeStartTyping(channel.thread, "Working...");
        },
        async "call.requested"({ data }, { channel }) {
            if ("callId" in data.owner)
                return;
            const buffered = channel.state.pendingToolCallMessage;
            channel.state.pendingToolCallMessage = null;
            if (buffered) {
                await safeStartTyping(channel.thread, truncate(buffered));
                return;
            }
            if (!showsActivity(data.capability))
                return;
            const label = callLabel(data);
            await safeStartTyping(channel.thread, truncate(`${label}...`));
        },
        async "content.delta"({ data }, { channel }) {
            await applyStreamDelta(channel, data);
        },
        async "interaction.opened"(event, ctx) {
            const { data } = event;
            const { channel } = ctx;
            const signIns = chatSdkSignIns(channel);
            if (signIns !== undefined)
                await showSignIn(sessionTables(ctx.view), data.interactionId, signIns);
        },
        async "interaction.settled"(event, ctx) {
            const { data } = event;
            const { channel } = ctx;
            const signIns = chatSdkSignIns(channel);
            if (signIns !== undefined)
                await settleSignIn(sessionTables(ctx.view), data, signIns);
            const resolution = requestSettlementOf(sessionTables(ctx.view), data);
            if (resolution !== undefined)
                await clearAnsweredCards({ resolutions: [resolution] }, channel);
        },
        committed: prompts,
        async "content.completed"({ data }, { channel, session }) {
            if (data.kind !== "text")
                return;
            const text = typeof data.value === "string" ? data.value : "";
            if (contentPhase(data.phase) === "narration") {
                channel.state.pendingToolCallMessage = text ? (firstNonEmptyLine(text) ?? null) : null;
                if (text) {
                    await ignoreNotImplemented(() => finalizeStream(channel, text, false));
                }
                else {
                    resetStream(channel.state);
                }
                return;
            }
            channel.state.pendingToolCallMessage = null;
            if (!text) {
                resetStream(channel.state);
                return;
            }
            try {
                await finalizeStream(channel, text, true);
            }
            catch (error) {
                await reportUndeliveredReply({
                    log,
                    name: SURFACE_NAME,
                    post: async (notice) => channel.thread?.post(notice),
                    state: channel.state,
                }, session.turn.id, error);
            }
        },
        async "turn.settled"({ data }, { channel }) {
            const notice = failureNotice(data, "turn");
            if (notice !== undefined)
                await channel.thread?.post(notice);
        },
        async "session.ended"({ data }, { channel }) {
            const notice = failureNotice(data, { restart: "message" });
            if (notice !== undefined)
                await channel.thread?.post(notice);
        },
    };
}
async function safeStartTyping(thread, status) {
    if (!thread)
        return;
    await ignoreNotImplemented(() => thread.startTyping(status));
}
async function retireInputCard(thread, messageId, label) {
    await ignoreNotImplemented(() => thread.adapter.editMessage(thread.id, messageId, renderRetiredInputRequest(label)));
}
function firstNonEmptyLine(text) {
    for (const line of text.split(/\r?\n/u)) {
        const trimmed = line.trim();
        if (trimmed.length > 0)
            return trimmed;
    }
    return undefined;
}
function truncate(text, max = MAX_TYPING_STATUS) {
    return text.length <= max ? text : `${text.slice(0, max - 1)}\u2026`;
}
async function bridgeSend(bot, message, options) {
    const from = activeFrom("send");
    const { adapterName, auth, inputAnswer, thread: threadInput, ...sendOptions } = options;
    const thread = serializeThread(bot, threadInput, adapterName);
    const state = { thread };
    if (inputAnswer !== undefined)
        state.inputAnswer = inputAnswer;
    return from(thread.id).send(message, {
        ...sendOptions,
        auth: auth ?? null,
        state,
    });
}
async function bridgeRespond(bot, answers, options, state) {
    const from = activeFrom("respond");
    const { adapterName, auth, thread: threadInput, ...respondOptions } = options;
    const thread = serializeThread(bot, threadInput, adapterName);
    return from(thread.id).respond(parseAnswers(answers), {
        ...respondOptions,
        auth: auth ?? null,
        ...(state !== undefined && { state }),
    });
}
function recordPrincipalUser(state, caller, payload) {
    if (caller === null)
        return;
    const thread = payload.state?.thread;
    const author = thread?.currentMessage?.author;
    if (author === undefined || author.isBot === true || author.isMe)
        return;
    const recorded = state.usersByPrincipal?.[caller.principalId];
    if (recorded === author.userId || recorded === null)
        return;
    state.usersByPrincipal = {
        ...state.usersByPrincipal,
        [caller.principalId]: recorded === undefined ? author.userId : null,
    };
}
function recordLatestMessage(state, payload) {
    const message = payload.state?.thread?.currentMessage;
    if (message === undefined || message.author.isMe)
        return;
    state.latestMessageId = message.id;
}
function chatSdkUserName(user) {
    return user.fullName || user.userName || undefined;
}
function recordPrincipalName(state, caller, payload) {
    if (caller === null)
        return;
    const delivered = payload.state;
    const author = payload.message === undefined ? undefined : delivered?.thread?.currentMessage?.author;
    const name = delivered?.responderName ??
        (author === undefined || author.isBot === true || author.isMe
            ? undefined
            : chatSdkUserName(author));
    if (name === undefined || state.namesByPrincipal?.[caller.principalId] === name)
        return;
    state.namesByPrincipal = { ...state.namesByPrincipal, [caller.principalId]: name };
}
function resolveInputAnswer(state, payload) {
    const answer = payload.state?.inputAnswer;
    if (answer === undefined)
        return undefined;
    const card = state.pendingInputCards?.[answer.messageId];
    const request = card?.requests.find((candidate) => card.resolved[candidate.interactionId] === undefined &&
        candidate.request.kind !== "sign-in" &&
        candidate.request.options?.some((option) => option.id === answer.optionId) === true);
    return request === undefined
        ? undefined
        : { optionId: answer.optionId, interactionId: request.interactionId };
}
function activeFrom(operation) {
    const active = contextStorage.getStore()?.get(ActiveWebhookKey);
    if (!active) {
        throw new Error(`chatSdkChannel().${operation} can only run during a Chat SDK webhook handler for this bridge.`);
    }
    return active.from;
}
function initialState() {
    return { pendingAuthMessageIds: {}, thread: null };
}
async function fetchAttachment(bot, url) {
    const ref = parseChatSdkFileRef(new URL(url));
    if (ref === null)
        return null;
    await bot.initialize();
    const rehydrated = bot.getAdapter(ref.adapter).rehydrateAttachment?.(ref.attachment);
    if (rehydrated?.fetchData === undefined) {
        throw new EveAttachmentError({
            adapterKind: "chat-sdk",
            kind: "resolver-threw",
            message: `the ${ref.adapter} adapter can't download it after the webhook returns.`,
        });
    }
    let data;
    try {
        data = await rehydrated.fetchData();
    }
    catch (cause) {
        if (cause instanceof EveAttachmentError)
            throw cause;
        throw new EveAttachmentError({
            adapterKind: "chat-sdk",
            cause,
            kind: "resolver-threw",
            message: `the ${ref.adapter} download failed.`,
        });
    }
    const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
    assertWithinLimit(bytes, DEFAULT_UPLOAD_POLICY.maxBytes, "chat-sdk");
    return { bytes, mediaType: ref.attachment.mimeType };
}
function threadFromState(bot, state) {
    if (!state.thread)
        return null;
    try {
        const serialized = state.thread;
        return new ThreadImpl({
            adapter: bot.getAdapter(serialized.adapterName),
            channelId: serialized.channelId,
            channelVisibility: serialized.channelVisibility,
            currentMessage: serialized.currentMessage
                ? Message.fromJSON(serialized.currentMessage)
                : undefined,
            id: serialized.id,
            isDM: serialized.isDM,
            stateAdapter: bot.getState(),
        });
    }
    catch (error) {
        log.warn("failed to rebuild Chat SDK thread from channel state", { error });
        return null;
    }
}
function serializeReceiveTarget(bot, target) {
    if (target.thread)
        return target.thread;
    if (!target.threadId) {
        throw new Error("chatSdkChannel().receive requires target.thread or target.threadId.");
    }
    return serializeThread(bot, target.threadId, target.adapterName);
}
function serializeThread(bot, thread, adapterName) {
    if (typeof thread === "string") {
        const resolvedAdapterName = adapterName ?? inferAdapterName(thread);
        const adapter = bot.getAdapter(resolvedAdapterName);
        return {
            _type: "chat:Thread",
            adapterName: resolvedAdapterName,
            channelId: adapter.channelIdFromThreadId(thread),
            channelVisibility: adapter.getChannelVisibility?.(thread),
            id: thread,
            isDM: adapter.isDM?.(thread) ?? false,
        };
    }
    if (isSerializedThread(thread))
        return thread;
    return thread.toJSON();
}
function isSerializedThread(value) {
    return "_type" in value && value._type === "chat:Thread";
}
function inferAdapterName(threadId) {
    const separator = threadId.indexOf(":");
    if (separator <= 0) {
        throw new Error("chatSdkChannel string thread references require options.adapterName.");
    }
    return threadId.slice(0, separator);
}
function adapterNames(adapters) {
    return Object.keys(adapters);
}
function routeForAdapter(adapterName, config) {
    const override = config.routes?.[adapterName];
    if (override)
        return override;
    const route = config.route ?? DEFAULT_ROUTE;
    return `${route.replace(/\/$/u, "")}/${adapterName}`;
}
