import { defineInteractiveAuthorization, defineMcpClientConnection } from "@nautilusengineering/teve/connections";

// The test puts a fake identity provider here. This file is bundled apart from
// the test, so the two meet through a global.
const FAKE = Symbol.for("teve.test.fake-auth");
type Fake = Parameters<typeof defineInteractiveAuthorization<{ verifier: string }>>[0];
const fake = (): Fake => (globalThis as typeof globalThis & { [FAKE]: Fake })[FAKE];

export default defineMcpClientConnection({
  url: process.env.TEVE_TEST_MCP_URL ?? "http://127.0.0.1:9/mcp",
  description: "The team's issue tracker.",
  auth: defineInteractiveAuthorization<{ verifier: string }>({
    getToken: (options) => fake().getToken(options),
    startAuthorization: (options) => fake().startAuthorization(options),
    completeAuthorization: (options) => fake().completeAuthorization(options),
  }),
});
