import { throwIfAborted } from "./abort-signal.js";
import { deliveryEvents } from "./delivery-events.js";
import { EVE_DELIVERY_ID_HEADER, EVE_SESSION_ID_HEADER } from "../protocol/session-http.js";
import { cancelUnlockedStream } from "./ndjson.js";
import { EVE_SESSION_ROUTE_PATH, createEveSessionRoutePath, createEveSessionStreamRoutePath, } from "../protocol/routes.js";
import { ClientAgentSession } from "./agent-session.js";
import { ClientError, createClientError } from "./client-error.js";
import { messageForRequest } from "./file-parts.js";
import { StreamDelivery } from "./delivery.js";
import { SessionNotActiveError } from "../../../channels/shims/channel.js";
import { DEFAULT_STREAM_RECONNECT_POLICY, followStreamIterable, openStreamBody, openedStreamFromResponse, sleep, } from "./open-stream.js";
import { prewarmClientSession, sendClientControl } from "./session-controls.js";
import { serializeOutputSchema } from "../shared/schema-emission.js";
import { createClientUrl } from "./url.js";
const SESSION_SEND_RETRY_BASE_DELAY_MS = 250;
const SESSION_SEND_RETRY_MAX_DELAY_MS = 2_000;
const SESSION_SEND_READY_TIMEOUT_MS = 20_000;
const followSession = Symbol("followClientSession");
const sendFollowed = Symbol("sendFollowedClientSession");
const SEND_STREAM_HOLD_MS = 10_000;
const inlinePostStream = new WeakSet();
/** One fixed, ID-addressed conversation with an eve agent. */
export class ClientSession {
    #context;
    #state;
    /** Built by the eve client, which supplies the session's transport context. */
    constructor(context, state) {
        this.#context = context;
        this.#state = state;
    }
    /** @internal */
    static async create(context, input) {
        const startedAt = Date.now();
        const canStreamInline = input.signal === undefined;
        const response = await postTurn(context, EVE_SESSION_ROUTE_PATH, input, true, input.stubs, undefined, undefined, canStreamInline ? 0 : undefined, input.operationId);
        const acceptedAt = Date.now();
        const { deliveryId, early, sessionId } = await acceptTurnResponse(context, response);
        const session = new ClientSession(context, { sessionId, streamIndex: 0 });
        const receipt = { deliveryId, startedAt, notReadyMs: 0, acceptedAt };
        return {
            delivery: session.#messageResponse(input, 0, deliveryId, receipt, early),
            session,
        };
    }
    /** @internal */
    static async prewarm(context, options = {}) {
        const response = await postCreateSession(context, options);
        const { sessionId } = await readAcceptedMessage(response);
        return new ClientSession(context, { sessionId, streamIndex: 0 });
    }
    /** The fixed session ID; reading it performs no I/O. */
    get id() {
        return this.#state.sessionId;
    }
    /** Current fixed session identity and durable stream cursor. */
    get state() {
        return this.#state;
    }
    /** Reads a finite prefix through the durable tail without advancing this handle. */
    async snapshot(options) {
        throwIfAborted(options?.signal);
        const events = [];
        let streamIndex = 0;
        for await (const { cursor, event } of this.#readStream({
            follow: false,
            signal: options?.signal,
            startIndex: 0,
        })) {
            events.push(event);
            streamIndex = cursor;
        }
        throwIfAborted(options?.signal);
        return { events, session: { ...this.#state, streamIndex } };
    }
    /** Sends a message to this exact session ID. */
    async send(message, options = {}) {
        return await this.#send({ ...options, message }, true, true);
    }
    /** Answers pending input requests on this exact session ID. */
    async respond(answers, options = {}) {
        if (answers.length === 0) {
            throw new Error("ClientSession.respond() requires at least one answer.");
        }
        return await this.#send({ ...options, answers }, false, true);
    }
    async [sendFollowed](input) {
        if (input.answers !== undefined && input.answers.length === 0) {
            throw new Error("ClientSession.respond() requires at least one answer.");
        }
        return await this.#send(input, input.answers === undefined, false);
    }
    async #send(input, retrySessionNotReady, opensStream) {
        const initialStreamIndex = this.#state.streamIndex;
        const path = createEveSessionRoutePath(this.#state.sessionId);
        const canStreamInline = opensStream && initialStreamIndex >= 0 && input.signal === undefined;
        const shouldOpenEarly = opensStream && (!canStreamInline || !inlinePostStream.has(this.#context));
        let early = NO_EARLY_STREAM;
        let response;
        let timing;
        try {
            ({ response, timing } = await postSessionSend(this.#context, path, input, retrySessionNotReady, this.#state.inbox, shouldOpenEarly
                ? () => {
                    early.release();
                    early = this.#openEarlyStream(initialStreamIndex, input);
                }
                : undefined, canStreamInline ? initialStreamIndex : undefined));
        }
        catch (error) {
            early.release();
            throw error;
        }
        const accepted = await acceptTurnResponse(this.#context, response, {
            expectedSessionId: this.#state.sessionId,
            fallbackInbox: this.#state.inbox,
            priorEarly: early,
        });
        this.#state = { ...this.#state, inbox: accepted.inbox };
        return this.#messageResponse(input, initialStreamIndex, accepted.deliveryId, { ...timing, deliveryId: accepted.deliveryId }, accepted.early);
    }
    #openEarlyStream(startIndex, input) {
        return earlyStream((signal) => openStreamBody({
            baseUrl: this.#context.baseUrl,
            path: createEveSessionStreamRoutePath(this.#state.sessionId),
            redirect: this.#context.redirect,
            resolveHeaders: () => this.#context.resolveHeaders(input.headers),
            retryPolicy: { ...DEFAULT_STREAM_RECONNECT_POLICY, maxAttempts: 1 },
            signal,
            startIndex,
        }));
    }
    /** Requests preparation of an existing idle session; never starts a model turn. */
    async prewarm(options) {
        return await prewarmClientSession({
            context: this.#context,
            sessionId: this.#state.sessionId,
            signal: options?.signal,
        });
    }
    /** Requests cooperative cancellation of this session's active turn. */
    async cancel(options) {
        return this.#control("cancel", options);
    }
    /** Cancels a running turn and every working task, then removes this session's model history. */
    async clear(options) {
        return this.#control("clear", options);
    }
    /** Queues context compaction without sending model input. */
    async compact(options) {
        return this.#control("compact", options);
    }
    /** Terminally retires this exact session ID. The handle remains pinned to it. */
    async end(options) {
        return this.#control("end", options);
    }
    async #control(kind, options) {
        const startIndex = this.#state.streamIndex;
        const receipt = await sendClientControl({
            context: this.#context,
            kind,
            options,
            sessionId: this.#state.sessionId,
        });
        return new StreamDelivery({
            ...receipt,
            createStream: (read) => this.#createEventStream(startIndex, { signal: read?.signal }, receipt.deliveryId, kind !== "end"),
        });
    }
    /** Opens this session's durable event stream from its stored cursor. */
    stream(options) {
        return this.#streamAndAdvance(options);
    }
    /**
     * The session an agent run opened, as this session's stream linked it.
     * Pass a `child.opened` event from this session, then follow the child
     * with `stream()`; reads use this session's base URL and credentials, for local
     * and remote agents alike.
     */
    agent(opened) {
        return new ClientAgentSession(this.#context, this.id, opened);
    }
    [followSession](options) {
        return this.#streamAndAdvance(options);
    }
    #messageResponse(input, initialStreamIndex, deliveryId, receipt, early) {
        return new StreamDelivery({
            createStream: (read) => this.#createEventStream(initialStreamIndex, { ...input, signal: read?.signal }, deliveryId, true, early.take()),
            deliveryId,
            receipt,
            sessionId: this.#state.sessionId,
        });
    }
    #createEventStream(initialStreamIndex, input, deliveryId, follow = true, opened) {
        return deliveryEvents(this.#streamAndAdvance({
            follow,
            headers: input.headers,
            opened,
            signal: input.signal,
            startIndex: initialStreamIndex,
            reconnect: input.reconnect,
        }), deliveryId, input.signal);
    }
    async *#streamAndAdvance(options) {
        const startIndex = options?.startIndex ?? this.#state.streamIndex;
        for await (const { cursor, event } of this.#readStream({
            follow: options?.follow,
            headers: options?.headers,
            opened: options?.opened,
            onCaughtUp: options?.onCaughtUp,
            onPosition: (position) => {
                this.#advanceStreamIndex(position);
                options?.onPosition?.(position);
            },
            resolveHeaders: options?.resolveHeaders,
            resolveReconnectPolicy: options?.resolveReconnectPolicy,
            signal: options?.signal,
            startIndex,
            reconnect: options?.reconnect,
        })) {
            this.#advanceStreamIndex(cursor);
            yield event;
        }
    }
    #advanceStreamIndex(streamIndex) {
        this.#state = {
            ...this.#state,
            streamIndex: Math.max(this.#state.streamIndex, streamIndex),
        };
    }
    #readStream(input) {
        return followStreamIterable({
            onCaughtUp: input.onCaughtUp,
            onPosition: input.onPosition,
            opened: input.opened,
            follow: input.follow,
            baseUrl: this.#context.baseUrl,
            resolveHeaders: () => this.#context.resolveHeaders(input.resolveHeaders?.() ?? input.headers),
            path: createEveSessionStreamRoutePath(this.#state.sessionId),
            redirect: this.#context.redirect,
            signal: input.signal,
            startIndex: input.startIndex,
            reconnect: input.reconnect,
            resolveReconnectPolicy: input.resolveReconnectPolicy,
        });
    }
}
export function sendFollowedClientSession(session, input) {
    return session[sendFollowed](input);
}
/** @internal */
export function followClientSession(session, options) {
    return session[followSession](options);
}
async function postSessionSend(context, path, input, retrySessionNotReady, inbox, onSent, streamStartIndex, operationId) {
    const startedAt = Date.now();
    const readyDeadline = startedAt + SESSION_SEND_READY_TIMEOUT_MS;
    let retryDelayMs = SESSION_SEND_RETRY_BASE_DELAY_MS;
    for (;;) {
        const attemptAt = Date.now();
        try {
            const response = await postTurn(context, path, input, false, undefined, inbox, onSent, streamStartIndex);
            onSent = undefined;
            const timing = { startedAt, notReadyMs: attemptAt - startedAt, acceptedAt: Date.now() };
            return { response, timing };
        }
        catch (error) {
            if (!retrySessionNotReady || !isSessionNotReady(error))
                throw error;
            const remainingMs = readyDeadline - Date.now();
            if (remainingMs <= 0)
                throw error;
            await sleep(Math.min(retryDelayMs, remainingMs), input.signal);
        }
        throwIfAborted(input.signal);
        retryDelayMs = Math.min(retryDelayMs * 2, SESSION_SEND_RETRY_MAX_DELAY_MS);
    }
}
async function postCreateSession(context, options) {
    const headers = await context.resolveHeaders(options.headers);
    const payload = { stubs: options.stubs, operationId: options.operationId };
    const body = Object.values(payload).every((value) => value === undefined) ? undefined : JSON.stringify(payload);
    if (body !== undefined)
        headers.set("content-type", "application/json");
    const response = await fetch(createClientUrl(context.baseUrl, EVE_SESSION_ROUTE_PATH), {
        body,
        headers,
        method: "POST",
        redirect: context.redirect,
        signal: options.signal ?? null,
    });
    if (!response.ok) {
        const responseBody = await response.text();
        throw new ClientError(response.status, responseBody, response.headers);
    }
    return response;
}
function isSessionNotReady(error) {
    return SessionNotActiveError.is(error) && error.retryable;
}
async function postTurn(context, path, input, requireMessage, stubs, inbox, onSent, streamStartIndex, operationId) {
    const body = createMessageBody(input, requireMessage);
    if (body === null) {
        throw new Error(requireMessage
            ? "Creating a session requires a non-empty message."
            : "A session turn requires a non-empty message or answers.");
    }
    if (stubs !== undefined)
        body.stubs = stubs;
    if (operationId !== undefined)
        body.operationId = operationId;
    if (inbox !== undefined)
        body.inbox = inbox;
    const headers = await context.resolveHeaders(input.headers);
    headers.set("content-type", "application/json");
    if (streamStartIndex !== undefined && !headers.has("accept")) {
        headers.set("accept", "application/x-ndjson, application/json");
    }
    const sent = fetch(createClientUrl(context.baseUrl, path, streamStartIndex === undefined ? undefined : { startIndex: String(streamStartIndex) }), {
        body: JSON.stringify(body),
        headers,
        method: "POST",
        redirect: context.redirect,
        signal: input.signal ?? null,
    });
    onSent?.();
    const response = await sent;
    if (!response.ok) {
        const responseBody = await response.text();
        throw createClientError(response.status, responseBody, response.headers);
    }
    return response;
}
function isNdjsonStreamResponse(response) {
    return (response.headers.get("content-type") ?? "")
        .toLowerCase()
        .includes("application/x-ndjson");
}
async function acceptTurnResponse(context, response, options = {}) {
    const streaming = isNdjsonStreamResponse(response);
    let early = options.priorEarly ?? NO_EARLY_STREAM;
    try {
        const accepted = streaming
            ? {
                deliveryId: response.headers.get(EVE_DELIVERY_ID_HEADER)?.trim() || undefined,
                inbox: options.fallbackInbox,
                sessionId: response.headers.get(EVE_SESSION_ID_HEADER)?.trim() || options.expectedSessionId,
            }
            : await readAcceptedMessage(response, options.expectedSessionId);
        if (!accepted.sessionId) {
            throw new Error("Message route did not return a session id.");
        }
        if (options.expectedSessionId !== undefined &&
            accepted.sessionId !== options.expectedSessionId) {
            throw new Error("Message route returned a different session id.");
        }
        if (accepted.deliveryId === undefined) {
            throw new Error("Message route did not return a delivery id. Update the server before sending with this client.");
        }
        if (streaming) {
            const adopted = earlyStreamFromResponse(response);
            inlinePostStream.add(context);
            early.release();
            early = adopted;
        }
        early.releaseAfter(SEND_STREAM_HOLD_MS);
        return {
            deliveryId: accepted.deliveryId,
            early,
            inbox: accepted.inbox,
            sessionId: accepted.sessionId,
        };
    }
    catch (error) {
        early.release();
        if (streaming)
            cancelUnlockedStream(response.body);
        throw error;
    }
}
async function readAcceptedMessage(response, expected) {
    const payload = (await response.json());
    const sessionId = (typeof payload.sessionId === "string" ? payload.sessionId : undefined) ??
        response.headers.get(EVE_SESSION_ID_HEADER)?.trim() ??
        expected;
    if (!sessionId)
        throw new Error("Message route did not return a session id.");
    return {
        sessionId,
        inbox: typeof payload.inbox === "string" ? payload.inbox : undefined,
        deliveryId: typeof payload.deliveryId === "string" && payload.deliveryId.length > 0
            ? payload.deliveryId
            : undefined,
    };
}
function createMessageBody(input, requireMessage) {
    const body = {};
    if (input.message !== undefined)
        body.message = messageForRequest(input.message);
    if (input.answers !== undefined && input.answers.length > 0) {
        body.answers = input.answers;
    }
    if (!requireMessage && input.message !== undefined && input.turnPolicy !== undefined) {
        body.turnPolicy = input.turnPolicy;
    }
    if (input.clientContext !== undefined)
        body.clientContext = input.clientContext;
    const outputSchema = serializeOutputSchema(input.outputSchema);
    if (outputSchema !== undefined)
        body.outputSchema = outputSchema;
    if (requireMessage && body.message === undefined)
        return null;
    if (body.message === undefined && body.answers === undefined)
        return null;
    return body;
}
const NO_EARLY_STREAM = { take: () => undefined, release() { }, releaseAfter() { } };
function holdEarlyStream(initial) {
    let pending = initial;
    let timer;
    const take = () => {
        const taken = pending;
        pending = undefined;
        clearTimeout(timer);
        return taken;
    };
    const release = () => take()?.cancel();
    return {
        take,
        release,
        releaseAfter(ms) {
            if (pending === undefined)
                return;
            timer = setTimeout(release, ms);
            timer.unref?.();
        },
    };
}
function earlyStreamFromResponse(response) {
    const opened = openedStreamFromResponse(response);
    return holdEarlyStream({
        cancel: opened.close,
        opened: Promise.resolve(opened),
    });
}
function earlyStream(open) {
    const controller = new AbortController();
    const opened = open(controller.signal).catch(() => undefined);
    return holdEarlyStream({
        opened,
        cancel() {
            controller.abort();
            void opened.then((unused) => unused?.close());
        },
    });
}
