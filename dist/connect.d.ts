import { type ClientConnectConfig } from "@temporalio/envconfig";
import { NativeConnection } from "@temporalio/worker";
export interface TemporalLink {
    connection: NativeConnection;
    namespace: string;
    description: string;
    close(): Promise<void>;
}
export declare function cloudConnectConfig(namespace: string, env?: NodeJS.ProcessEnv): ClientConnectConfig;
export declare function connectFromEnv(cloudNamespace?: string): Promise<TemporalLink | undefined>;
export declare function temporalCliPath(): string | undefined;
export declare function connectLocal(root: string, options: {
    start: boolean;
}): Promise<TemporalLink>;
