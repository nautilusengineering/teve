import type { SessionAuthContext } from "../../../../channels/shims/channel.js";
import type { A2aTaskExecution } from "./execution.js";
export declare const A2A_REQUEST_BODY_MAX_BYTES: number;
export declare function a2aRequestBodyMaxBytes(maxUploadBytes: number): number;
export type A2aOperations = Pick<A2aTaskExecution, "cancelTask" | "getTask" | "listTasks" | "sendMessage" | "streamMessage" | "subscribe">;
export declare function handleA2aJsonRpc(request: Request, auth: SessionAuthContext | null, execution: A2aOperations, maxBodyBytes?: number): Promise<Response>;
