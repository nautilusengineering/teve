// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/sandbox/runtime/bash-job-reference.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { EVE_PACKAGE_NAME } from "../../../../sandbox/shims/environment.js";
export const BASH_JOB_TASK_WORKFLOW_NAME = "bashJobTaskWorkflow";
export const bashJobTaskWorkflowReference = {
    workflowId: `workflow//${EVE_PACKAGE_NAME}//${BASH_JOB_TASK_WORKFLOW_NAME}`,
};
