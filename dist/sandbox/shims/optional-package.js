export async function importOptionalEnginePackage(input) {
    try {
        return await input.importModule();
    }
    catch (cause) {
        throw new Error(`The \`${input.packageName}\` package failed to load. Run your package manager's install.`, {
            cause,
        });
    }
}
export const loadOptionalEnginePackage = importOptionalEnginePackage;
