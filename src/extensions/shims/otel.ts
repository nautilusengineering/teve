export const SpanStatusCode = { ERROR: 2 } as const;

const noopSpan = {
  setAttributes(_attributes: Record<string, unknown>) {},
  setStatus(_status: { code: number; message?: string }) {},
  end() {},
};

export const trace = {
  getTracer(_name: string) {
    return {
      startSpan(_name: string) {
        return noopSpan;
      },
    };
  },
};
