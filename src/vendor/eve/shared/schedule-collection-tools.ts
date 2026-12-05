// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/shared/schedule-collection-tools.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export function scheduleCollectionToolPrefix(collection: string): string {
  return `schedule__${collection.replaceAll("/", "-")}`;
}

export function scheduleCollectionToolSlot(collection: {
  readonly name: string;
  readonly namedScope?: { readonly definition: string };
}): string {
  return scheduleCollectionToolPrefix(collection.namedScope?.definition ?? collection.name);
}
