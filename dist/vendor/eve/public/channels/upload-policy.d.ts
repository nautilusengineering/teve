import type { MessageContent, MessageFilePart } from "../../shared/message-content.js";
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
export declare const DEFAULT_UPLOAD_POLICY: UploadPolicyConfig;
export type UploadPolicyViolation = {
    readonly kind: "too-large";
    readonly mediaType: string;
    readonly filename?: string;
    readonly byteLength: number;
    readonly limit: number;
} | {
    readonly kind: "disallowed-media-type";
    readonly mediaType: string;
    readonly filename?: string;
    readonly allowedMediaTypes: readonly string[];
};
export declare function mergeUploadPolicy(override?: UploadPolicyInput, base?: UploadPolicyConfig): UploadPolicy;
export declare function isUploadsDisabled(policy: UploadPolicy): boolean;
export declare function isMediaTypeAllowed(mediaType: string, policy: UploadPolicy): boolean;
export declare function evaluateFilePart(part: MessageFilePart, policy: UploadPolicy): UploadPolicyViolation | null;
export declare function collectUploadPolicyViolations(content: MessageContent, policy: UploadPolicy): readonly UploadPolicyViolation[];
export declare function formatUploadPolicyViolation(violation: UploadPolicyViolation): string;
