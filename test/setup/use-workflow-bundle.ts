import path from "node:path";
import { type ReplayWorkerOptions, Worker, type WorkerOptions } from "@temporalio/worker";

const bundlePath = process.env.TEVE_TEST_WORKFLOW_BUNDLE;
const repoRoot = path.resolve(import.meta.dirname, "../..");
const defaultWorkflowPaths = new Set([
  path.join(repoRoot, "src", "workflow.ts"),
  path.join(repoRoot, "dist", "workflow.js"),
]);

function withPrebuiltBundle<T extends Pick<WorkerOptions, "workflowBundle" | "workflowsPath" | "bundlerOptions" | "interceptors" | "dataConverter">>(
  options: T
): T {
  if (!bundlePath || options.workflowBundle !== undefined || options.workflowsPath === undefined) {
    return options;
  }
  if (!defaultWorkflowPaths.has(path.resolve(options.workflowsPath))) {
    return options;
  }
  if (
    options.interceptors?.workflowModules !== undefined ||
    options.dataConverter?.payloadConverterPath !== undefined ||
    options.dataConverter?.failureConverterPath !== undefined
  ) {
    return options;
  }
  const { workflowsPath: _path, bundlerOptions: _bundler, ...rest } = options;
  return { ...rest, workflowBundle: { codePath: bundlePath } } as T;
}

if (bundlePath) {
  const create = Worker.create.bind(Worker);
  const runReplayHistory = Worker.runReplayHistory.bind(Worker);
  Worker.create = (options: WorkerOptions) => create(withPrebuiltBundle(options));
  Worker.runReplayHistory = (options: ReplayWorkerOptions, history: unknown, workflowId?: string) =>
    runReplayHistory(withPrebuiltBundle(options), history, workflowId);
}
