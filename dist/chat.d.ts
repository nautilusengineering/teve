import type { Client } from "@temporalio/client";
export interface ChatOptions {
    agent: string;
    session: string;
    taskQueue?: string;
}
export declare function createChat(client: Client, options: ChatOptions): {
    run: () => Promise<void>;
    notify: (text: string) => void;
};
