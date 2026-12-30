import type { ToolArtifactStore } from "./tool-artifacts.js";
export interface PostgresQueryResult<Row = Record<string, unknown>> {
    readonly rows: readonly Row[];
    readonly rowCount?: number | null;
}
export interface PostgresQueryClient {
    query<Row = Record<string, unknown>>(text: string, values?: readonly unknown[]): Promise<PostgresQueryResult<Row>>;
}
export interface PostgresTransactionClient extends PostgresQueryClient {
    release(): void;
}
export interface PostgresPoolLike extends PostgresQueryClient {
    connect(): Promise<PostgresTransactionClient>;
}
export interface ArtifactBlobBackend {
    put(key: string, bytes: Uint8Array, contentType: string, signal?: AbortSignal): Promise<void>;
    get(key: string, signal?: AbortSignal): Promise<Uint8Array | undefined>;
    delete(keys: readonly string[], signal?: AbortSignal): Promise<void>;
}
export interface PostgresToolArtifactStoreOptions {
    schema?: string;
    tablePrefix?: string;
    sweepIntervalMs?: number;
    blobs?: ArtifactBlobBackend;
    blobPrefix?: string;
}
export declare function postgresToolArtifactStore(pool: PostgresPoolLike, options?: PostgresToolArtifactStoreOptions): ToolArtifactStore & {
    sweep(): Promise<void>;
    close(): void;
};
