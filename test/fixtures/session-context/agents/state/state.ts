import { defineState } from "@nautilusengineering/teve/context";

export const count = defineState("test.count", () => 0);
export const other = defineState("test.other", () => 0);
export const opened = defineState("test.opened", () => 0);
export const prepared = defineState("test.prepared", () => 0);
export const delivered = defineState("test.delivered", () => 0);
export const settled = defineState("test.settled", () => 0);
export const configured = defineState("test.configured", () => 0);
