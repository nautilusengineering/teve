import { summarizeMessage } from "./session-store-helpers.js";
let submissionSequence = 0;
export class OptimisticMessageSubmissions {
    #optimistic;
    #show;
    #submissions = new Map();
    constructor(show, optimistic) {
        this.#show = show;
        this.#optimistic = optimistic;
    }
    reset() {
        this.#submissions.clear();
        this.#publish();
    }
    discardUnconfirmed() {
        let changed = false;
        for (const [id, submission] of this.#submissions) {
            if (submission.deliveryId === undefined && submission.error === undefined) {
                this.#submissions.delete(id);
                changed = true;
            }
        }
        if (changed)
            this.#publish();
    }
    submit(input, turnId) {
        if (input.message === undefined)
            return undefined;
        const id = crypto.randomUUID?.() ?? `submission_${(submissionSequence += 1).toString()}`;
        this.#submissions.set(id, { id, message: summarizeMessage(input.message), turnId });
        this.#publish();
        return id;
    }
    resubmit(id, input) {
        if (id === undefined)
            return this.submit(input);
        const previous = this.#submissions.get(id);
        if (input.message === undefined)
            this.#submissions.delete(id);
        else
            this.#submissions.set(id, { ...previous, id, message: summarizeMessage(input.message) });
        this.#publish();
        return input.message === undefined ? undefined : id;
    }
    correlate(id, deliveryId) {
        if (id === undefined)
            return;
        const submission = this.#submissions.get(id);
        if (submission !== undefined)
            this.#submissions.set(id, { ...submission, deliveryId });
    }
    reconcile(view) {
        for (const [id, submission] of this.#submissions) {
            const row = submission.deliveryId === undefined ? undefined : view.deliveries[submission.deliveryId];
            if (submission.turnId === undefined && row?.turnId !== undefined)
                this.#submissions.set(id, { ...submission, turnId: row.turnId });
            if (row?.consumedAt !== undefined || row?.reason === "withdrawn")
                this.#submissions.delete(id);
            else if ((row?.status === "settled" || view.session.status === "ended") &&
                submission.error === undefined) {
                this.fail(new Error(row?.reason ?? "The message was not consumed."), id);
            }
        }
        this.#publish();
    }
    fail(error, id) {
        if (id === undefined)
            return;
        const submission = this.#submissions.get(id);
        if (submission !== undefined) {
            this.#submissions.set(id, { ...submission, error: { message: error.message } });
            this.#publish();
        }
    }
    get awaitingReceipt() {
        return [...this.#submissions.values()].some((submission) => submission.deliveryId === undefined && submission.error === undefined);
    }
    #publish() {
        this.#show([...this.#submissions.values()].filter((submission) => this.#optimistic || submission.error !== undefined));
    }
}
