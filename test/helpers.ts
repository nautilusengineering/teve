import { cpSync, mkdtempSync } from "node:fs";
import path from "node:path";
import type { Client } from "@temporalio/client";
import { WorkflowStreamClient } from "@temporalio/workflow-streams/client";
import { EVENTS_TOPIC, type SessionEvent } from "../src/types.js";

const repoRoot = path.resolve(import.meta.dirname, "..");

export function copyFixture(name = "project"): string {
  const root = mkdtempSync(path.join(repoRoot, "test", ".tmp-"));
  cpSync(path.join(repoRoot, "test", "fixtures", name), root, { recursive: true });
  return root;
}

export async function waitForSessionEvent(
  client: Client, workflowId: string, matches: (event: SessionEvent) => boolean, offset = 0,
): Promise<void> {
  const stream = WorkflowStreamClient.create(client, workflowId);
  await client.connection.withDeadline(Date.now() + 20_000, async () => {
    for await (const { data } of stream.subscribe<SessionEvent>(EVENTS_TOPIC, offset, { resultType: true })) {
      if (matches(data)) return;
    }
    throw new Error(`The stream ended before the expected event in ${workflowId}.`);
  });
}
