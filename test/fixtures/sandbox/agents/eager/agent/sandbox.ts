import { defineSandbox } from "@nautilusengineering/teve/sandbox";
import { RecordingSandbox } from "../../../lib/recording-sandbox.js";

export const environment = RecordingSandbox.environment({ idleTimeoutMs: 0 });

export default defineSandbox(() => environment.open());
