import { defineSandbox } from "@nautilusengineering/teve/sandbox";
import { JustBashSandbox } from "@nautilusengineering/teve/sandbox/just-bash";

export const environment = JustBashSandbox.environment();

export default defineSandbox(() => environment.open());
