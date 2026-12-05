export interface RankCandidate {
    readonly name: string;
    readonly description: string;
    readonly inputSchema?: Readonly<Record<string, unknown>>;
    readonly connection?: {
        readonly description: string;
        readonly name: string;
    };
}
export declare function rankCandidates<T extends RankCandidate>(query: string, candidates: readonly T[]): T[];
export declare function isEmptyQuery(query: string): boolean;
export declare function closestNames(name: string, candidates: readonly RankCandidate[]): string[];
export declare function compareCodeUnits(a: string, b: string): number;
