type Schema = Record<string, unknown>;
interface SignatureInput {
    readonly name: string;
    readonly inputSchema?: Record<string, unknown>;
    readonly outputSchema?: Record<string, unknown>;
}
export declare function renderToolSignature(input: SignatureInput): string;
export declare function renderOutputType(outputSchema: Schema | undefined): string | undefined;
export declare function isIdentifier(name: string): boolean;
export {};
