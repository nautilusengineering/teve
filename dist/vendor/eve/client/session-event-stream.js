export class SessionEventStream {
    #controller = new AbortController();
    #caughtUp = Promise.withResolvers();
    caughtUp = this.#caughtUp.promise;
    #ended = false;
    #headers;
    #reconnectPolicy;
    constructor(transport, options) {
        this.setOptions(options);
        void this.caughtUp.catch(() => { });
        void (async () => {
            let historical = true;
            try {
                const events = transport.openStream({
                    onCaughtUp: () => {
                        historical = false;
                        this.#caughtUp.resolve();
                    },
                    onPosition: (position) => {
                        if (!this.#controller.signal.aborted)
                            options.onPosition?.(position);
                    },
                    resolveHeaders: () => this.#headers,
                    resolveReconnectPolicy: () => this.#reconnectPolicy,
                    signal: this.#controller.signal,
                    startIndex: options.startIndex,
                });
                for await (const event of events) {
                    if (this.#controller.signal.aborted)
                        return;
                    options.onEvent(event, historical);
                    if (this.#controller.signal.aborted)
                        return;
                    if (event.type === "session.ended")
                        break;
                }
                this.#caughtUp.resolve();
            }
            catch (error) {
                this.#ended = true;
                this.#caughtUp.reject(error);
                if (!this.#controller.signal.aborted)
                    options.onError(error);
            }
            finally {
                this.#ended = true;
            }
        })();
    }
    get ended() {
        return this.#ended;
    }
    setOptions(options) {
        if ("headers" in options)
            this.#headers = options.headers;
        if ("reconnect" in options)
            this.#reconnectPolicy = options.reconnect;
    }
    close() {
        this.#ended = true;
        const error = new DOMException("Session stream was detached.", "AbortError");
        this.#controller.abort(error);
        this.#caughtUp.reject(error);
    }
}
