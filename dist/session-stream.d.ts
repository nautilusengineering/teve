import { type Client } from "@temporalio/client";
import type { WorkflowStreamItem } from "@temporalio/workflow-streams/client";
/**
 * Follows a session's stream from `from` through the `streamItems` Query, which spends none of the run's
 * Workflow Updates. It reads again 100 ms after a read that found items. After an empty read it describes
 * the workflow, at a tenth of the time since the last item and between 100 ms and 1 s, and reads only once the
 * history grew. Without `updateRunId` it follows Continue-As-New to the latest run. It ends after it reads the rest of a closed run.
 * An empty `topics` reads every topic. While no worker answers the Query, it waits and reads again, as after an
 * empty read. `signal` ends the read during a wait or a Query, which `return()` cannot do until the next item, and
 * the read gives no item after it.
 */
export declare function readSessionStream(client: Client, workflowId: string, topics: string[], from: number, signal?: AbortSignal, updateRunId?: string): AsyncGenerator<WorkflowStreamItem<unknown>>;
