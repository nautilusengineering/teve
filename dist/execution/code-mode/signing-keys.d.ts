export declare class ProgramSigningKeyError extends Error {
}
export declare function readProgramSigningKeys(): {
    current: string;
    previous?: string;
};
