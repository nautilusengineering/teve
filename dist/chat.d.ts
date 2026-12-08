import type { Client } from "@temporalio/client";
export interface ChatOptions {
    agent: string;
    session: string;
    taskQueue?: string;
}
/**
 * What to write to take a step's text off a terminal `width` columns wide. `shown` is the output since that text began
 * at the start of a line, and `lines` are the lines among it that are not the step's text, which are printed again.
 */
export declare function eraseStep(shown: string, lines: readonly string[], width: number): string;
export declare function createChat(client: Client, options: ChatOptions): {
    run: () => Promise<void>;
    notify: (text: string) => void;
};
