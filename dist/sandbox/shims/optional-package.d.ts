interface OptionalPackage<T> {
    importModule(): Promise<T>;
    missingMessage: string;
    packageName: string;
    appRoot: string;
    autoInstall?: boolean;
    ignoredOptionalDependencies?: readonly string[];
}
export declare function importOptionalEnginePackage<T>(input: OptionalPackage<T>): Promise<T>;
export declare const loadOptionalEnginePackage: typeof importOptionalEnginePackage;
export {};
