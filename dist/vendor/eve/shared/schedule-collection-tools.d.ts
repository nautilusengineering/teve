export declare function isScheduleCollectionTool(slot: string, name: string): boolean;
export declare function scheduleCollectionToolPrefix(collection: string): string;
export declare function scheduleCollectionToolSlot(collection: {
    readonly name: string;
    readonly namedScope?: {
        readonly definition: string;
    };
}): string;
