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
