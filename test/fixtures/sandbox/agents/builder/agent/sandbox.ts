import { defineSandbox } from "teve/sandbox";
import { JustBashSandbox } from "teve/sandbox/just-bash";

export const environment = JustBashSandbox.environment({
  prepare: async (sandbox) => {
    await sandbox.writeTextFile({ path: "built.txt", content: `${process.env.TEVE_TEST_BUILD ?? "unset"}\n` });
  },
});

export default defineSandbox(() => environment.open());
