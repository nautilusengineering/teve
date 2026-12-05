import { type Client, WorkflowUpdateFailedError } from "@temporalio/client";
import { ApplicationFailure } from "@temporalio/common";
import { expect, test, vi } from "vitest";
import { createConnectionCallbackRoutes } from "../src/connections/callback-route.js";
import { callbackToken } from "../src/connections/runtime.js";
import { INLINE_SIGN_IN_CALLBACK_NAME_REQUIRED, INLINE_SIGN_IN_NONCE_PREFIX } from "../src/tool-auth-ref.js";
import { SIGN_IN_UPDATE, type SignInCallbackInput } from "../src/types.js";
import { createEveConnectionCallbackRoutePath } from "../src/vendor/eve/protocol/routes.js";

const sessionId = "teve:linker:test";
const attemptId = "fe255036-d620-41d6-a61b-1cb3e4d0a9c7";
const nonce = "5cf29606-4e5b-4244-bf14-dd03142d5668";
const name = `teve__inline_${"a".repeat(64)}`;
const largeBody = "code=" + "x".repeat(34_000);

function request(nonce: string, body: string): Request {
  const path = createEveConnectionCallbackRoutePath(name, attemptId, callbackToken(sessionId, nonce));
  return new Request(`https://teve.test${path}`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body,
  });
}

function route() {
  const execute = vi.fn(async (_update: string, _options: { args: [SignInCallbackInput] }) => {});
  const client = { workflow: { getHandle: () => ({ executeUpdate: execute }) } } as unknown as Client;
  return { handler: createConnectionCallbackRoutes({ client }), execute };
}

test("a legacy connection with an inline-looking name forwards its full callback", async () => {
  const { handler, execute } = route();
  expect((await handler(request(nonce, largeBody)))?.status).toBe(200);
  expect(execute).toHaveBeenCalledExactlyOnceWith(SIGN_IN_UPDATE, {
    args: [{ attemptId, nonce, callback: { method: "POST", params: { code: largeBody.slice(5) }, body: largeBody } }],
  });
});

test("a marked inline attempt rejects an oversized callback before sending an Update", async () => {
  const { handler, execute } = route();
  expect((await handler(request(INLINE_SIGN_IN_NONCE_PREFIX + nonce, largeBody)))?.status).toBe(413);
  expect(execute).not.toHaveBeenCalled();
});

test("an unmarked attempt binds its connection name only when the workflow confirms inline sign-in", async () => {
  const { handler, execute } = route();
  const needsName = new WorkflowUpdateFailedError("Update rejected", ApplicationFailure.nonRetryable(
    "The pending inline sign-in needs its callback name.", INLINE_SIGN_IN_CALLBACK_NAME_REQUIRED,
  ));
  execute.mockRejectedValueOnce(needsName);
  expect((await handler(request(nonce, "code=good")))?.status).toBe(200);
  expect(execute.mock.calls.map(([, { args: [input] }]) => input.name)).toEqual([undefined, name]);

  execute.mockClear().mockRejectedValueOnce(needsName);
  expect((await handler(request(nonce, largeBody)))?.status).toBe(413);
  expect(execute).toHaveBeenCalledTimes(1);
});
