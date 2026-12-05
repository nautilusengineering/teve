import { defineAgent } from "@nautilusengineering/teve";

export default defineAgent({ model: "revision", dynamicDefinitions: "step", stopWhen: () => false });
