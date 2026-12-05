import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { readBoundedRequestBytes } from "../channels/server.js";
import {
  type ChannelEvent,
  type ChannelOccurrence,
  type ChannelOnEvent,
  type ChannelOnSubscribe,
  type ChannelSubscriptionsDefinition,
  defineChannel,
  type EmitChannelEventFn,
  POST,
} from "../channels/shims/channel.js";
import { isObject, type JsonObject } from "../vendor/eve/protocol/session-events/json.js";
import { frameUntrustedSubscriptionMessage } from "./events.js";
import { MAX_OCCURRENCE_ID_BYTES } from "./types.js";

const DESCRIPTION_BYTES = 8 * 1024;
const TRUNCATION = "\n[payload truncated]";
const GITHUB_CHANNEL_NAME = "github";
const WEBHOOK_EMIT_CONCURRENCY = 8;
const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;

const ciScope = z.strictObject({
  owner: z.string().trim().min(1).toLowerCase().describe("GitHub repository owner."),
  repo: z.string().trim().min(1).toLowerCase().describe("GitHub repository name."),
  branch: z.string().min(1).optional().describe("Exact head branch."),
  headSha: z.string().min(1).optional().describe("Exact head commit SHA."),
  pullRequest: z.number().int().positive().optional().describe("Pull request number."),
});
const workflowScope = ciScope.extend({
  workflow: z.string().min(1).optional().describe("Exact GitHub Actions workflow name."),
});

interface GitHubCiSubscriptionOptions {
  readonly onSubscribe: ChannelOnSubscribe;
  readonly onEvent?: (delivery: Parameters<ChannelOnEvent>[0]) => boolean | Promise<boolean>;
}

export function githubCiSubscriptions(options: GitHubCiSubscriptionOptions): ChannelSubscriptionsDefinition {
  if (typeof options.onSubscribe !== "function") throw new TypeError("GitHub CI subscriptions require an onSubscribe authorization callback.");
  return {
    catalog: [
      {
        name: "check_suite.completed",
        description: "A GitHub check suite completed. Watch a repository, head branch, commit SHA, or pull request.",
        inputSchema: ciScope,
      },
      {
        name: "workflow_run.completed",
        description: "A GitHub Actions workflow completed. Watch a repository, head branch, commit SHA, pull request, or workflow name.",
        inputSchema: workflowScope,
      },
    ],
    onSubscribe: options.onSubscribe,
    async onEvent(delivery) {
      if (options.onEvent !== undefined && !await options.onEvent(delivery)) return null;
      return describeGitHubCiEvent(delivery.event, delivery.subscription.channelName);
    },
  };
}

export function verifyGitHubWebhookSignature(
  secret: string,
  body: string | Uint8Array,
  signature: string | null | undefined
): boolean {
  if (secret.length === 0 || signature == null || !/^sha256=[0-9a-fA-F]{64}$/.test(signature)) return false;
  const expected = createHmac("sha256", secret).update(body).digest();
  return timingSafeEqual(expected, Buffer.from(signature.slice(7), "hex"));
}

function truncateUtf8(text: string, limit: number): string {
  const bytes = Buffer.from(text);
  if (bytes.length <= limit) return text;
  const clipped = new TextDecoder().decode(bytes.subarray(0, limit - Buffer.byteLength(TRUNCATION)), { stream: true });
  return clipped + TRUNCATION;
}

export function describeGitHubCiEvent(event: ChannelEvent, channelName = GITHUB_CHANNEL_NAME): string {
  const payload = typeof event.data.payload === "string" ? event.data.payload : JSON.stringify(event.data.payload ?? event.data);
  const repository = typeof event.data.repository === "string" ? event.data.repository : undefined;
  const conclusion = typeof event.data.conclusion === "string" ? event.data.conclusion : undefined;
  const context = [repository !== undefined && `Repository: ${JSON.stringify(repository)}`,
    conclusion !== undefined && `Conclusion: ${JSON.stringify(conclusion)}`].filter(Boolean).join("\n");
  const message = frameUntrustedSubscriptionMessage({
    channelName,
    eventName: event.name,
    occurrenceId: event.id,
    text: context ? `${context}\n\n${payload}` : payload,
  });
  return truncateUtf8(message, DESCRIPTION_BYTES);
}

interface GitHubCiOccurrence {
  readonly event: string;
  readonly occurrence: ChannelOccurrence;
  readonly scopes: readonly JsonObject[];
}

function readCiOccurrence(event: "check_suite" | "workflow_run", id: string, payload: Record<string, unknown>): GitHubCiOccurrence | undefined {
  const repository = payload.repository;
  const subject = payload[event];
  if (!isObject(repository) || !isObject(subject)) return undefined;
  const fullName = typeof repository.full_name === "string" ? repository.full_name.split("/") : [];
  const repo = {
    owner: fullName[0]?.trim().toLowerCase(),
    repo: fullName[1]?.trim().toLowerCase(),
  };
  if (fullName.length !== 2 || !repo.owner || !repo.repo) return undefined;
  const base = { owner: repo.owner, repo: repo.repo };
  const eventName = `${event}.completed`;
  const narrowed = {
    branch: subject.head_branch,
    headSha: subject.head_sha,
    workflow: event === "workflow_run" ? subject.name : undefined,
  };
  const scopes: JsonObject[] = [base];
  for (const [key, value] of Object.entries(narrowed)) {
    if (typeof value === "string" && value.length > 0) scopes.push(...scopes.map((scope) => ({ ...scope, [key]: value })));
  }
  const pullRequests = new Set<number>();
  if (Array.isArray(subject.pull_requests)) {
    for (const pr of subject.pull_requests) {
      if (isObject(pr) && typeof pr.number === "number" && Number.isSafeInteger(pr.number) && pr.number > 0) {
        pullRequests.add(pr.number);
      }
    }
  }
  const withoutPullRequest = [...scopes];
  for (const pullRequest of pullRequests) {
    scopes.push(...withoutPullRequest.map((scope) => ({ ...scope, pullRequest })));
  }

  return {
    event: eventName,
    scopes,
    occurrence: {
      id,
      data: {
        ...base,
        repository: `${base.owner}/${base.repo}`,
        pullRequests: [...pullRequests],
        ...(typeof subject.conclusion === "string" && { conclusion: subject.conclusion }),
        payload: truncateUtf8(JSON.stringify(payload), DESCRIPTION_BYTES),
      },
    },
  };
}

async function emitScopes(emit: EmitChannelEventFn, delivery: GitHubCiOccurrence): Promise<boolean> {
  let matched = false;
  let failure: PromiseRejectedResult | undefined;
  for (let index = 0; index < delivery.scopes.length; index += WEBHOOK_EMIT_CONCURRENCY) {
    const batch = delivery.scopes.slice(index, index + WEBHOOK_EMIT_CONCURRENCY);
    const results = await Promise.allSettled(batch.map(async (scope) => emit(delivery.event, scope, delivery.occurrence)));
    for (const result of results) {
      if (result.status === "rejected") failure ??= result;
      else matched ||= result.value;
    }
  }
  if (failure !== undefined) throw failure.reason;
  return matched;
}

export function createGitHubCiChannel(options: GitHubCiSubscriptionOptions & {
  readonly webhookSecret: string;
  readonly path?: string;
  readonly maxBodyBytes?: number;
}) {
  if (options.webhookSecret.length === 0) throw new TypeError("GitHub CI channels require a webhook secret.");
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1) throw new TypeError("maxBodyBytes must be a positive integer.");
  return defineChannel({
    experimental: { subscriptions: githubCiSubscriptions(options) },
    routes: [POST(options.path ?? "/github/webhooks", async (request, args) => {
      const body = await readBoundedRequestBytes(request, maxBodyBytes);
      if (body === undefined) return new Response("Payload Too Large", { status: 413 });
      if (!verifyGitHubWebhookSignature(options.webhookSecret, body, request.headers.get("x-hub-signature-256"))) {
        return new Response("Invalid webhook signature.", { status: 401 });
      }

      const event = request.headers.get("x-github-event");
      if (event !== "check_suite" && event !== "workflow_run") return Response.json({ matched: false });
      let payload: unknown;
      try {
        payload = JSON.parse(new TextDecoder().decode(body));
      } catch {
        return new Response("Invalid webhook payload.", { status: 400 });
      }
      if (!isObject(payload)) return new Response("Invalid webhook payload.", { status: 400 });
      if (payload.action !== "completed") return Response.json({ matched: false });
      const id = request.headers.get("x-github-delivery")?.trim();
      const delivery = id && Buffer.byteLength(JSON.stringify(id)) - 2 <= MAX_OCCURRENCE_ID_BYTES ? readCiOccurrence(event, id, payload) : undefined;
      if (delivery === undefined) return new Response("Invalid webhook occurrence.", { status: 400 });

      try {
        return Response.json({ matched: await emitScopes(args.experimental.subscriptions.emit, delivery) });
      } catch {
        return new Response("GitHub CI event intake failed.", { status: 503 });
      }
    })],
  });
}
