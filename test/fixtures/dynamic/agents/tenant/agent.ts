import { defineAgent, defineDynamic } from "teve";

export default defineAgent({
  model: defineDynamic((ctx) => (ctx.session.name.startsWith("vip") ? "mock-vip" : "mock")),
});
