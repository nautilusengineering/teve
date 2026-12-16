// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/shared/upload-policy.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
/**
 * Framework policy for inbound attachments. Either the literal
 * `"disabled"` (reject every attachment) or a structural config.
 */
export type UploadPolicy = "disabled" | UploadPolicyConfig;

/**
 * - `maxBytes` caps the decoded payload size. Zero also rejects every
 *   attachment; negative values are invalid.
 * - `allowedMediaTypes` is either `"*"` or a list of exact or wildcard
 *   patterns. A pattern ending in `/*` matches any subtype (e.g.
 *   `image/*` matches `image/png`).
 */
export interface UploadPolicyConfig {
  readonly maxBytes: number;
  readonly allowedMediaTypes: readonly string[] | "*";
}

/** Author-facing input accepted by channel factories. */
export type UploadPolicyInput = "disabled" | Partial<UploadPolicyConfig>;
