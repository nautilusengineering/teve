// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/shared/answers-delivery-id.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export function answersDeliveryId(deliveryId: string): string {
  return `answers_${deliveryId}`;
}
