// Adapted from vercel-labs/durable-harness@5440b9daf1c3, packages/harness-claude-code/src/inbox.ts.
// Copyright 2026 Vercel Inc. Apache-2.0; see src/vendor/durable-harness/LICENSE.
export class TurnInput {
    items = [];
    ended = false;
    wake;
    /**
     * Adds an item. Resolves to true once the reader has taken the item and
     * has come back for the next one, which is when the Agent SDK has written
     * the item to Claude Code. Resolves to false when the input ended first.
     */
    push(item) {
        if (this.ended)
            return Promise.resolve(false);
        return new Promise((resolve) => {
            this.items.push({ item, taken: resolve });
            this.wake?.();
        });
    }
    end() {
        this.ended = true;
        for (const { taken } of this.items.splice(0))
            taken(false);
        this.wake?.();
    }
    async *[Symbol.asyncIterator]() {
        while (true) {
            for (let next = this.items.shift(); next !== undefined; next = this.items.shift()) {
                yield next.item;
                next.taken(true);
            }
            if (this.ended)
                return;
            await new Promise((resolve) => {
                this.wake = resolve;
            });
            this.wake = undefined;
        }
    }
}
