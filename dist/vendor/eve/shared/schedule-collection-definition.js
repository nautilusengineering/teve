// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/shared/schedule-collection-definition.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export const SCHEDULE_COLLECTION_DEFINITION_BRAND = Symbol.for("eve:schedule-collection-definition");
export const SCHEDULE_COLLECTION_SOURCE = Symbol.for("eve:schedule-collection-source");
export function stampScheduleCollectionSource(value, identity) {
    const existing = readScheduleCollectionSource(value);
    if (existing !== undefined) {
        if (existing.application !== identity.application ||
            existing.collection !== identity.collection ||
            existing.logicalPath !== identity.logicalPath ||
            existing.sourceId !== identity.sourceId) {
            throw new Error("Schedule collection source identity does not match its compiled module.");
        }
        return;
    }
    Object.defineProperty(value, SCHEDULE_COLLECTION_SOURCE, {
        configurable: false,
        enumerable: false,
        value: Object.freeze({ ...identity }),
    });
}
export function readScheduleCollectionSource(value) {
    return Reflect.get(value, SCHEDULE_COLLECTION_SOURCE);
}
export function isScheduleCollectionDefinition(value) {
    return (typeof value === "object" &&
        value !== null &&
        Reflect.get(value, SCHEDULE_COLLECTION_DEFINITION_BRAND) === true);
}
