interface PublicUrlRequestOptions {
    readonly headers: Readonly<Record<string, string>>;
    readonly maxResponseSize: number;
    readonly signal: AbortSignal;
}
export declare function requestPublicUrl(urlText: string, options: PublicUrlRequestOptions): Promise<Response>;
export {};
