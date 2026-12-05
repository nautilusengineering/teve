import { defineSandbox } from "@nautilusengineering/teve/sandbox";
import { RecordingSandbox } from "../../../lib/recording-sandbox.js";

export const environment = RecordingSandbox.environment({ idleTimeoutMs: 3_000 });

export default defineSandbox(() => environment.open());
