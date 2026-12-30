import type { MessageContent, MessageFilePart } from "../shared/message-content.js";
import type { UploadPolicy, UploadPolicyConfig, UploadPolicyInput } from "../shared/upload-policy.js";
export type { UploadPolicy, UploadPolicyConfig, UploadPolicyInput } from "../shared/upload-policy.js";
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
export declare function uploadPolicyRejectionNote(part: {
    readonly filename?: string;
}, policy: UploadPolicy | undefined, mediaType?: string, byteLength?: number): {
    readonly text: string;
    readonly type: "text";
} | undefined;
