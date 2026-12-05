export declare const DAEMON_NAME = "teve";
export declare const DOCKERFILE = "Dockerfile.teve";
export declare function prepareDeploy(root: string): string[];
export declare function runVercelDeploy(root: string, options: {
    yes?: boolean;
}): Promise<void>;
