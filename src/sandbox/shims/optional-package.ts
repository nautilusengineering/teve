interface OptionalPackage<T> {
  importModule(): Promise<T>;
  missingMessage: string;
  packageName: string;
  appRoot: string;
  autoInstall?: boolean;
  ignoredOptionalDependencies?: readonly string[];
}

export async function importOptionalEnginePackage<T>(input: OptionalPackage<T>): Promise<T> {
  try {
    return await input.importModule();
  } catch (cause) {
    throw new Error(`The \`${input.packageName}\` package failed to load. Run your package manager's install.`, {
      cause,
    });
  }
}

export const loadOptionalEnginePackage = importOptionalEnginePackage;
