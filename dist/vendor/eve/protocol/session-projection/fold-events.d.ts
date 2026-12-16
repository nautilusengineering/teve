import { type FoldOptions, type ReceivedEvent } from "./fold.js";
import type { SessionPreviews, SessionView } from "./tables.js";
export declare function foldEvents<TEvent extends ReceivedEvent>(view: SessionView, events: readonly TEvent[], options?: FoldOptions & {
    readonly previews?: SessionPreviews;
}): readonly TEvent[];
export declare function viewOfEvents(events: readonly ReceivedEvent[]): {
    readonly view: SessionView;
    readonly previews: SessionPreviews;
};
