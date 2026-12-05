import { createHmac, timingSafeEqual } from "node:crypto";

export interface ProgramCheckpoint {
  readonly version: string;
  readonly programId: string;
  readonly step: number;
  readonly sourceDigest: string;
  readonly deadlineMs: number;
  readonly toolNames?: readonly string[];
  readonly agentNames: readonly string[];
  readonly maxSubagents: number;
  readonly agentCalls: number;
  readonly hostCalls: number;
  readonly completedHostCalls: number;
  readonly logBytes: number;
  readonly pending: readonly { readonly index: number; readonly interruptionId: string }[];
}

function signature(body: string, key: string): string {
  return createHmac("sha256", key).update("teve/code-mode/checkpoint\0").update(body).digest("base64url");
}

export function signCheckpoint(state: ProgramCheckpoint, runnerToken: string, key: string): string {
  const metadata = Buffer.from(JSON.stringify(state)).toString("base64url");
  const body = `${metadata}.${runnerToken}`;
  return `${signature(body, key)}.${body}`;
}

export function readCheckpoint(continuation: string, keys: readonly string[]): {
  state: ProgramCheckpoint;
  runnerToken: string;
} {
  const separator = continuation.indexOf(".");
  const body = continuation.slice(separator + 1);
  const mac = Buffer.from(continuation.slice(0, separator));
  const verified = keys.some((key) => {
    const expected = Buffer.from(signature(body, key));
    return mac.length === expected.length && timingSafeEqual(mac, expected);
  });
  if (!verified) {
    throw new Error("The continuation signature is invalid.");
  }
  const metadataEnd = body.indexOf(".");
  const state = JSON.parse(Buffer.from(body.slice(0, metadataEnd), "base64url").toString()) as ProgramCheckpoint;
  return { state, runnerToken: body.slice(metadataEnd + 1) };
}
