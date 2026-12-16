export declare function serializeUrlFilePart(url: URL): string;
export declare function isSerializedUrlFilePart(data: unknown): data is string;
export declare function deserializeUrlFilePart(data: string): URL;
export declare function hasInternalRefScheme(data: string): boolean;
