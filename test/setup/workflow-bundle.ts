import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bundleWorkflowCode, DefaultLogger } from "@temporalio/worker";
import { workflowBundlerOptions } from "../../src/model-activity.js";

export default async function setupWorkflowBundle(): Promise<() => void> {
  const workflowsPath = fileURLToPath(new URL("../../src/workflow.ts", import.meta.url));
  const bundle = await bundleWorkflowCode({
    workflowsPath,
    logger: new DefaultLogger("ERROR"),
    ...workflowBundlerOptions,
  });
  const dir = mkdtempSync(path.join(tmpdir(), "teve-workflow-bundle-"));
  const codePath = path.join(dir, "workflow-bundle.js");
  writeFileSync(codePath, bundle.code);
  process.env.TEVE_TEST_WORKFLOW_BUNDLE = codePath;
  return () => {
    delete process.env.TEVE_TEST_WORKFLOW_BUNDLE;
    rmSync(dir, { recursive: true, force: true });
  };
}
