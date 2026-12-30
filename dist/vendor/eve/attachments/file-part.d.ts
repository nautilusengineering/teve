export interface DescribedFilePart {
    readonly filename?: string;
    readonly mediaType: string;
    readonly size?: number;
    readonly unavailable?: true;
    readonly url?: string;
}
export declare function describeFilePart(data: unknown, mediaType: string, filename: string | undefined): DescribedFilePart;
