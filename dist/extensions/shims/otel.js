export const SpanStatusCode = { ERROR: 2 };
const noopSpan = {
    setAttributes(_attributes) { },
    setStatus(_status) { },
    end() { },
};
export const trace = {
    getTracer(_name) {
        return {
            startSpan(_name) {
                return noopSpan;
            },
        };
    },
};
