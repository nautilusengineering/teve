// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/client/optimistic-message-submissions.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths and backported Eve 1.31 session lifecycle behavior and removes withdrawn messages.
import type { LocalSubmission } from "./conversation.js";
import { summarizeMessage } from "./session-store-helpers.js";
import type { SendTurnPayload } from "./types.js";
import type { SessionView } from "../protocol/session-projection/tables.js";

type Submission = LocalSubmission & { readonly deliveryId?: string };

let submissionSequence = 0;

export class OptimisticMessageSubmissions {
  readonly #optimistic: boolean;
  readonly #show: (submissions: readonly LocalSubmission[]) => void;
  readonly #submissions = new Map<string, Submission>();

  constructor(show: (submissions: readonly LocalSubmission[]) => void, optimistic: boolean) {
    this.#show = show;
    this.#optimistic = optimistic;
  }

  reset(): void {
    this.#submissions.clear();
    this.#publish();
  }

  discardUnconfirmed(): void {
    let changed = false;
    for (const [id, submission] of this.#submissions) {
      if (submission.deliveryId === undefined && submission.error === undefined) {
        this.#submissions.delete(id);
        changed = true;
      }
    }
    if (changed) this.#publish();
  }

  submit(input: SendTurnPayload, turnId?: string): string | undefined {
    if (input.message === undefined) return undefined;
    const id = crypto.randomUUID?.() ?? `submission_${(submissionSequence += 1).toString()}`;
    this.#submissions.set(id, { id, message: summarizeMessage(input.message), turnId });
    this.#publish();
    return id;
  }

  resubmit(id: string | undefined, input: SendTurnPayload): string | undefined {
    if (id === undefined) return this.submit(input);
    const previous = this.#submissions.get(id);
    if (input.message === undefined) this.#submissions.delete(id);
    else this.#submissions.set(id, { ...previous, id, message: summarizeMessage(input.message) });
    this.#publish();
    return input.message === undefined ? undefined : id;
  }

  correlate(id: string | undefined, deliveryId: string): void {
    if (id === undefined) return;
    const submission = this.#submissions.get(id);
    if (submission !== undefined) this.#submissions.set(id, { ...submission, deliveryId });
  }

  reconcile(view: SessionView): void {
    for (const [id, submission] of this.#submissions) {
      const row =
        submission.deliveryId === undefined ? undefined : view.deliveries[submission.deliveryId];
      if (submission.turnId === undefined && row?.turnId !== undefined)
        this.#submissions.set(id, { ...submission, turnId: row.turnId });
      if (row?.consumedAt !== undefined || row?.reason === "withdrawn") this.#submissions.delete(id);
      else if (
        (row?.status === "settled" || view.session.status === "ended") &&
        submission.error === undefined
      ) {
        this.fail(new Error(row?.reason ?? "The message was not consumed."), id);
      }
    }
    this.#publish();
  }

  fail(error: Error, id: string | undefined): void {
    if (id === undefined) return;
    const submission = this.#submissions.get(id);
    if (submission !== undefined) {
      this.#submissions.set(id, { ...submission, error: { message: error.message } });
      this.#publish();
    }
  }

  get awaitingReceipt(): boolean {
    return [...this.#submissions.values()].some(
      (submission) => submission.deliveryId === undefined && submission.error === undefined,
    );
  }

  #publish(): void {
    this.#show(
      [...this.#submissions.values()].filter(
        (submission) => this.#optimistic || submission.error !== undefined,
      ),
    );
  }
}
