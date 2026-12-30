function blocks(line) {
    const content = line.message?.content;
    return Array.isArray(content) ? content : [];
}
export function toolUses(line) {
    if (line.type !== "assistant")
        return [];
    return blocks(line).flatMap((block) => block.type === "tool_use" && typeof block.id === "string"
        ? [{ callId: block.id, name: typeof block.name === "string" ? block.name : "", input: block.input }]
        : []);
}
export function toolResultIds(line) {
    if (line.type !== "user")
        return [];
    return blocks(line).flatMap((block) => block.type === "tool_result" && typeof block.tool_use_id === "string" ? [block.tool_use_id] : []);
}
export function textOf(line) {
    return blocks(line)
        .flatMap((block) => (block.type === "text" && typeof block.text === "string" ? [block.text] : []))
        .join("");
}
export function foldedMessage(line) {
    if (line.type !== "attachment")
        return undefined;
    const attachment = line.attachment;
    return attachment?.type === "queued_command" && typeof attachment.source_uuid === "string" ? attachment.source_uuid : undefined;
}
export const lineBytes = (line) => Buffer.byteLength(JSON.stringify(line));
/** The most bytes of transcript in one message to the workflow. Temporal limits a payload to 2 MB. */
const BATCH_BYTES = 256 * 1024;
export class WorkflowTranscript {
    options;
    lines;
    calls = new Set();
    users = new Set();
    folds = new Set();
    waiters = new Map();
    held = [];
    timer;
    sending = Promise.resolve();
    failed = false;
    coalesceMs;
    constructor(options) {
        this.options = options;
        this.lines = [...options.loaded];
        this.coalesceMs = options.coalesceMs ?? 150;
        for (const line of this.lines)
            this.note(line);
    }
    all() {
        return this.lines;
    }
    /**
     * Whether the session holds a transcript to resume: one with a message in
     * it. Lines from before a crash can be queue operations alone, and Claude
     * Code refuses to resume those. Such a session starts again under the same ID.
     */
    get hasSession() {
        return this.options.loaded.some((line) => (line.type === "user" || line.type === "assistant") && Boolean(line.uuid));
    }
    hasUser(uuid) {
        return this.users.has(uuid);
    }
    folded(uuid) {
        return this.folds.has(uuid);
    }
    async append(key, entries) {
        if (key.subpath !== undefined || this.failed)
            return;
        for (const line of entries) {
            this.lines.push(line);
            this.held.push(line);
            this.note(line);
        }
        if (this.coalesceMs <= 0)
            this.release();
        else
            this.timer ??= setTimeout(() => this.release(), this.coalesceMs);
    }
    async load(key) {
        return key.subpath === undefined && this.options.loaded.length > 0 ? [...this.options.loaded] : null;
    }
    async flush() {
        this.release();
        await this.sending;
        if (this.failed)
            throw new Error("The session did not take the transcript of the turn.");
    }
    /**
     * Wait for the tool call's transcript entry to reach workflow history before executing it. On timeout
     * the call stays unexecuted.
     */
    async barrier(callId, timeoutMs) {
        if (!this.calls.has(callId)) {
            await new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                    const others = this.waiters.get(callId)?.filter((waiter) => waiter !== done) ?? [];
                    if (others.length > 0)
                        this.waiters.set(callId, others);
                    else
                        this.waiters.delete(callId);
                    reject(new Error(`the transcript line of tool call ${callId} did not arrive within ${timeoutMs} ms`));
                }, timeoutMs);
                const done = () => {
                    clearTimeout(timer);
                    resolve();
                };
                this.waiters.set(callId, [...(this.waiters.get(callId) ?? []), done]);
            });
        }
        await this.flush();
    }
    release() {
        clearTimeout(this.timer);
        this.timer = undefined;
        const lines = this.held.splice(0);
        if (lines.length === 0)
            return;
        this.sending = this.sending.then(async () => {
            if (this.failed)
                return;
            try {
                await this.sendLines(lines);
            }
            catch (error) {
                this.failed = true;
                this.options.onFailure(error);
            }
        });
    }
    async sendLines(lines) {
        let batch = [];
        let bytes = 0;
        for (const held of lines) {
            const line = this.options.dehydrate === undefined ? held : await this.options.dehydrate(held);
            const size = lineBytes(line);
            if (batch.length > 0 && bytes + size > BATCH_BYTES) {
                await this.options.send(batch, bytes);
                batch = [];
                bytes = 0;
            }
            batch.push(line);
            bytes += size;
        }
        if (batch.length > 0)
            await this.options.send(batch, bytes);
    }
    note(line) {
        if (line.type === "user" && line.uuid)
            this.users.add(line.uuid);
        const folded = foldedMessage(line);
        if (folded !== undefined) {
            this.users.add(folded);
            this.folds.add(folded);
        }
        for (const { callId } of toolUses(line)) {
            this.calls.add(callId);
            for (const waiter of this.waiters.get(callId) ?? [])
                waiter();
            this.waiters.delete(callId);
        }
    }
}
