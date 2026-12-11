import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DefaultLogger } from "@temporalio/worker";
import { bundleTeveWorkflows } from "../../src/worker.js";

export default async function setupWorkflowBundle(): Promise<() => void> {
  const dir = mkdtempSync(path.join(tmpdir(), "teve-workflow-bundle-"));
  const { codePath } = await bundleTeveWorkflows({
    outputPath: path.join(dir, "workflow-bundle.js"),
    logger: new DefaultLogger("ERROR"),
  });
  process.env.TEVE_TEST_WORKFLOW_BUNDLE = codePath;
  return () => {
    delete process.env.TEVE_TEST_WORKFLOW_BUNDLE;
    rmSync(dir, { recursive: true, force: true });
  };
}
