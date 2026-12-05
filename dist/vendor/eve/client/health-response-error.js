// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/client/health-response-error.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { EveError } from "../shared/eve-error.js";
/** A successful health request returned an unusable payload. */
export class HealthResponseError extends EveError {
    static errorName = "HealthResponseError";
    issues;
    constructor(issues = []) {
        const detail = issues.length === 0 ? "" : ` (${issues.join("; ")})`;
        super("invalid_health_response", `The server returned an unrecognized eve health response.${detail}`);
        this.issues = issues;
    }
}
