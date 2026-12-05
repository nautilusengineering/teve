// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/shared/schedule-timezone.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export function validateScheduleTimezone(timezone) {
    const normalized = timezone.trim();
    if (normalized.length === 0 || normalized.length > 50 || /^[+-]/.test(normalized)) {
        throw new Error("Schedule timezone must be a valid IANA timezone.");
    }
    try {
        return new Intl.DateTimeFormat("en-US", { timeZone: normalized }).resolvedOptions().timeZone;
    }
    catch {
        throw new Error(`Invalid IANA timezone: ${normalized}`);
    }
}
