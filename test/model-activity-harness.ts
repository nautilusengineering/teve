import type { Client } from "@temporalio/client";
import { defaultPayloadConverter } from "@temporalio/common";
import { MockActivityEnvironment } from "@temporalio/testing";
import { DefaultLogger } from "@temporalio/worker";
import { decodePayloadWire } from "@temporalio/workflow-streams/workflow";
import { MockProviderV4 } from "ai/test";
import { createModelActivities, type Model } from "../src/model-activity.js";

export function setupModelActivity(model: Model, info: ConstructorParameters<typeof MockActivityEnvironment>[0] = {}) {
  const published: { topic: string; part: unknown }[] = [];
  const client = {
    withAbortSignal: (_signal: AbortSignal, run: () => unknown) => run(),
    workflow: {
      getHandle: () => ({
        async signal(_name: string, batch: { items: { topic: string; data: string }[] }) {
          for (const { topic, data } of batch.items) {
            const bytes = defaultPayloadConverter.fromPayload<Uint8Array>(decodePayloadWire(data));
            published.push({ topic, part: JSON.parse(new TextDecoder().decode(bytes)) });
          }
        },
      }),
    },
  } as unknown as Client;
  const environment = new MockActivityEnvironment(info, { logger: new DefaultLogger("ERROR"), client });
  const activities = createModelActivities(new MockProviderV4({ languageModels: { mock: model } }));
  return { activities, environment, published };
}
