// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/client/session-event-stream.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths and backported Eve 1.31 session lifecycle behavior.
import type { SessionStoreTransport } from "./session-store-transport.js";
import type { SessionStreamOptions } from "./types.js";
import type { SessionStreamEvent } from "../protocol/session-event.js";

export interface SessionEventStreamOptions {
  readonly startIndex?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly reconnect?: SessionStreamOptions["reconnect"];
  readonly onEvent: (event: SessionStreamEvent, historical: boolean) => void;
  readonly onError: (error: unknown) => void;
  readonly onPosition?: (position: number) => void;
}

export class SessionEventStream {
  readonly #controller = new AbortController();
  readonly #caughtUp = Promise.withResolvers<void>();
  readonly caughtUp = this.#caughtUp.promise;
  #ended = false;
  #headers: SessionEventStreamOptions["headers"];
  #reconnectPolicy: SessionStreamOptions["reconnect"];

  constructor(transport: SessionStoreTransport, options: SessionEventStreamOptions) {
    this.setOptions(options);
    void this.caughtUp.catch(() => {});
    void (async () => {
      let historical = true;
      try {
        const events = transport.openStream({
          onCaughtUp: () => {
            historical = false;
            this.#caughtUp.resolve();
          },
          onPosition: (position) => {
            if (!this.#controller.signal.aborted) options.onPosition?.(position);
          },
          resolveHeaders: () => this.#headers,
          resolveReconnectPolicy: () => this.#reconnectPolicy,
          signal: this.#controller.signal,
          startIndex: options.startIndex,
        });
        for await (const event of events) {
          if (this.#controller.signal.aborted) return;
          options.onEvent(event, historical);
          if (this.#controller.signal.aborted) return;
          if (event.type === "session.ended") break;
        }
        this.#caughtUp.resolve();
      } catch (error) {
        this.#ended = true;
        this.#caughtUp.reject(error);
        if (!this.#controller.signal.aborted) options.onError(error);
      } finally {
        this.#ended = true;
      }
    })();
  }

  get ended(): boolean {
    return this.#ended;
  }

  setOptions(options: Pick<SessionEventStreamOptions, "headers" | "reconnect">): void {
    if ("headers" in options) this.#headers = options.headers;
    if ("reconnect" in options) this.#reconnectPolicy = options.reconnect;
  }

  close(): void {
    this.#ended = true;
    const error = new DOMException("Session stream was detached.", "AbortError");
    this.#controller.abort(error);
    this.#caughtUp.reject(error);
  }
}
