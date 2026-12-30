export declare const SpanStatusCode: {
    readonly ERROR: 2;
};
export declare const trace: {
    getTracer(_name: string): {
        startSpan(_name: string): {
            setAttributes(_attributes: Record<string, unknown>): void;
            setStatus(_status: {
                code: number;
                message?: string;
            }): void;
            end(): void;
        };
    };
};
