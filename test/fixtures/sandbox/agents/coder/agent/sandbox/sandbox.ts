import { defineSandbox } from "teve/sandbox";
import { JustBashSandbox } from "teve/sandbox/just-bash";

export const environment = JustBashSandbox.environment();

export default defineSandbox(() => environment.open());
