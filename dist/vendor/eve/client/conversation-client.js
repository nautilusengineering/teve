import { isFactType, isProgressType } from "../protocol/session-events/catalog.js";
import { AgentStreamFollower } from "./agent-stream-follower.js";
import { Conversation } from "./conversation.js";
import { assertAnswerable } from "./session-store-helpers.js";
import { SessionEventStream, } from "./session-event-stream.js";
export class ConversationClient {
    #conversation = new Conversation();
    #follower;
    #stream;
    #onChange;
    constructor(onChange) {
        this.#onChange = onChange;
    }
    get conversation() {
        return this.#conversation.state;
    }
    get view() {
        return this.#conversation.view;
    }
    confirmSubmission(id, deliveryId) {
        this.#conversation.confirmSubmission(id, deliveryId);
    }
    holdUnconfirmedMessages(hold) {
        this.#conversation.holdUnconfirmedMessages(hold);
    }
    get streaming() {
        return this.#stream !== undefined && !this.#stream.ended;
    }
    showSubmissions(submissions) {
        this.#conversation.setSubmissions(submissions);
    }
    projectAnswers(answers) {
        if (!answers?.length)
            return undefined;
        const conversation = this.#conversation;
        const pending = conversation.answer(answers);
        this.#onChange();
        const withdraw = () => {
            if (conversation !== this.#conversation)
                return;
            pending();
            this.#onChange();
        };
        withdraw.accept = (deliveryId) => {
            if (conversation !== this.#conversation)
                return;
            pending.accept(deliveryId);
            this.#onChange();
        };
        return withdraw;
    }
    replaceAnswers(retract, input) {
        retract?.();
        assertAnswerable(input, this.conversation);
        return this.projectAnswers(input.answers);
    }
    observe(event, options = {}) {
        if (!this.#conversation.observe(event))
            return false;
        options.onAccepted?.(event);
        options.reconcile?.(event);
        if (options.notify !== false) {
            this.#onChange();
            if (event.meta.endOfLine !== false)
                this.reconcileFollowing();
        }
        return true;
    }
    reconcileFollowing() {
        this.#follower?.reconcile();
    }
    hydrate(event) {
        assertCurrentSavedEvent(event);
        const covered = this.#conversation.view.position;
        if (!this.#conversation.observe(event))
            return false;
        const { next, position, endOfLine } = event.meta;
        const trailing = isProgressType(event.type) && position.line === covered - 1 && position.index > 0;
        if (position.line < covered && !trailing)
            throw new TypeError("Saved events overlap source lines already covered by the conversation. " +
                "Save the ordered events as eve read them, or read the session again from position 0.");
        if (next !== undefined) {
            if (endOfLine !== true || !Number.isSafeInteger(next) || next < position.line + 1)
                throw new TypeError("Saved `meta.next` must cover a complete source line with a safe integer cursor. " +
                    "Save the events as eve read them, or read the session again from position 0.");
            this.#conversation.advancePosition(next);
        }
        return true;
    }
    follow(session, policy) {
        const subagents = session.subagents;
        if (subagents === undefined)
            return;
        this.#follower ??= new AgentStreamFollower({
            session: {
                agent: subagents.agent.bind(subagents),
                id: session.id,
                stream: () => {
                    throw new Error("Root session stream is driven by SessionEventStream.");
                },
            },
            policy,
            conversation: this.#conversation,
            onChange: this.#onChange,
        });
        this.#follower.start();
    }
    stream(session, options) {
        if (this.#stream !== undefined && !this.#stream.ended) {
            this.#stream.setOptions(options);
            return this.#stream;
        }
        this.#stream = new SessionEventStream(session, {
            ...options,
            startIndex: options.startIndex ?? this.#conversation.view.position,
        });
        return this.#stream;
    }
    advancePosition(position) {
        this.#conversation.advancePosition(position);
    }
    discardUnacceptedAnswers() {
        this.#conversation.discardUnacceptedAnswers();
    }
    closeStream() {
        this.#stream?.close();
        this.#stream = undefined;
        this.#conversation.discardUncommitted();
    }
    stop() {
        this.#follower?.abortAll();
        this.closeStream();
    }
    reset() {
        this.stop();
        this.#follower = undefined;
        this.#conversation = new Conversation();
    }
}
function assertCurrentSavedEvent(event) {
    const { meta, type } = event;
    if (meta?.position !== undefined && (isFactType(type) || isProgressType(type)))
        return;
    throw new TypeError(`Saved session event ${JSON.stringify(type)} has no stream position this eve version can ` +
        "read; it was likely saved by eve < 27. Discard saved `initialEvents` and the saved " +
        "session state from before the upgrade, then start a new session.");
}
