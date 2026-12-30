// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/sandbox/runtime/multiplexed-command.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { Writable } from "node:stream";
function createOutputChannel() {
    let canceled = false;
    let controller;
    const stream = new ReadableStream({
        cancel() {
            canceled = true;
        },
        start(value) {
            controller = value;
        },
    });
    return {
        stream,
        close() {
            if (!canceled) {
                controller.close();
            }
        },
        enqueue(chunk) {
            if (!canceled) {
                controller.enqueue(chunk);
            }
        },
        error(cause) {
            if (!canceled) {
                controller.error(cause);
            }
        },
    };
}
function createChannelWritable(channel) {
    const writable = new Writable({
        write(chunk, encoding, callback) {
            const bytes = typeof chunk === "string"
                ? Buffer.from(chunk, encoding)
                : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
            channel.enqueue(bytes);
            callback();
        },
    });
    writable.on("error", () => undefined);
    return writable;
}
function createStdinStream(command, signals) {
    let abortSignal;
    return new WritableStream({
        start(controller) {
            abortSignal = AbortSignal.any([...signals, controller.signal]);
        },
        async write(chunk) {
            await command.writeStdin(chunk, { abortSignal });
        },
        async close() {
            await command.closeStdin({ abortSignal });
        },
        async abort() {
            const stopped = AbortSignal.any([...signals]);
            if (!stopped.aborted)
                await command.closeStdin({ abortSignal: stopped });
        },
    });
}
export async function adaptStreamingCommandToSandboxProcess(input) {
    const { abortSignal: signal, onRelease } = input;
    const stdout = createOutputChannel();
    const stderr = createOutputChannel();
    const started = Promise.withResolvers();
    let done = false;
    let released = false;
    let killPromise;
    let startedCommand;
    const releaseOnce = () => {
        if (released)
            return;
        released = true;
        onRelease?.();
    };
    const kill = () => (killPromise ??= Promise.resolve().then(async () => {
        await startedCommand?.kill?.();
        releaseOnce();
    }));
    const killOnAbort = () => {
        if (!done && startedCommand !== undefined) {
            void kill().catch(() => undefined);
        }
    };
    const disarmKill = () => signal?.removeEventListener("abort", killOnAbort);
    signal?.addEventListener("abort", killOnAbort, { once: true });
    const runPromise = Promise.resolve().then(() => input.start({
        onStart(command) {
            startedCommand = command;
            started.resolve(command);
            if (signal?.aborted)
                killOnAbort();
        },
        stderr: createChannelWritable(stderr),
        stdout: createChannelWritable(stdout),
    }));
    const settled = runPromise.then((finished) => {
        startedCommand ??= finished;
        started.resolve(finished);
        done = true;
        disarmKill();
        releaseOnce();
        stdout.close();
        stderr.close();
        return { exitCode: finished.exitCode };
    }, (error) => {
        if (signal?.aborted && startedCommand !== undefined) {
            void kill().catch(() => undefined);
        }
        started.reject(error);
        done = true;
        disarmKill();
        releaseOnce();
        const cause = signal?.aborted ? signal.reason : error;
        stdout.error(cause);
        stderr.error(cause);
        throw cause;
    });
    settled.catch(() => undefined);
    await started.promise;
    return {
        stderr: stderr.stream,
        stdout: stdout.stream,
        wait: () => settled,
        kill,
    };
}
export function adaptMultiplexedCommandToSandboxProcess(input) {
    const { abortSignal: signal, command } = input;
    const encoder = new TextEncoder();
    const stdout = createOutputChannel();
    const stderr = createOutputChannel();
    const outputs = { stderr, stdout };
    const logsDone = (async () => {
        try {
            for await (const log of command.logs({ signal })) {
                outputs[input.getOutput(log)].enqueue(encoder.encode(log.data));
            }
            stdout.close();
            stderr.close();
        }
        catch (error) {
            const cause = signal?.aborted ? signal.reason : error;
            stdout.error(cause);
            stderr.error(cause);
            throw cause;
        }
    })();
    let waitPromise;
    let killPromise;
    const stopped = new AbortController();
    const kill = () => {
        stopped.abort();
        return (killPromise ??= Promise.resolve().then(() => command.kill()));
    };
    const killOnAbort = () => void kill().catch(() => undefined);
    const disarmKill = () => signal?.removeEventListener("abort", killOnAbort);
    if (signal?.aborted)
        killOnAbort();
    signal?.addEventListener("abort", killOnAbort, { once: true });
    void logsDone.then(disarmKill, () => undefined);
    return {
        stdin: input.stdin === undefined
            ? undefined
            : createStdinStream(input.stdin, signal === undefined ? [stopped.signal] : [stopped.signal, signal]),
        stderr: stderr.stream,
        stdout: stdout.stream,
        wait() {
            return (waitPromise ??= Promise.resolve().then(async () => {
                const finished = await command.wait({ signal });
                disarmKill();
                await logsDone;
                return { exitCode: finished.exitCode };
            }));
        },
        kill,
    };
}
