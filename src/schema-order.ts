type RequestBody = Record<string, unknown>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function inOrderOf(given: unknown, sent: unknown): unknown {
  if (Array.isArray(sent)) {
    return sent.map((item: unknown, index) => inOrderOf(Array.isArray(given) ? (given as unknown[])[index] : undefined, item));
  }
  if (!isRecord(sent)) return sent;
  const model = isRecord(given) ? given : {};
  const keys = [...Object.keys(model).filter((key) => key in sent), ...Object.keys(sent).filter((key) => !(key in model))];
  return Object.fromEntries(keys.map((key) => [key, inOrderOf(model[key], sent[key])]));
}

export function withCallersOrder(body: RequestBody, given: unknown): RequestBody {
  const config = body.output_config;
  const format = isRecord(config) ? config.format : undefined;
  if (!isRecord(config) || !isRecord(format) || format.schema === undefined) return body;
  return { ...body, output_config: { ...config, format: { ...format, schema: inOrderOf(given, format.schema) } } };
}
