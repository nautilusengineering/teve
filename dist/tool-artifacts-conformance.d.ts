import { type ToolArtifactStore } from "./tool-artifacts.js";
export interface VerifyToolArtifactStoreOptions {
    concurrentWrites?: boolean;
}
export declare function verifyToolArtifactStore(createStore: () => Promise<ToolArtifactStore & {
    close?: () => void | Promise<void>;
}> | (ToolArtifactStore & {
    close?: () => void | Promise<void>;
}), options?: VerifyToolArtifactStoreOptions): Promise<void>;
