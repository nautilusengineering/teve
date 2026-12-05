import { expect, test } from "vitest";
import { clientJson, clientToolDeclarations, clientToolValue } from "../src/client-tool-schema.js";

const declaration = { name: "local", description: "Data: read the local value.", inputSchema: {}, outputSchema: {} };

test("only client results reject data URLs", () => {
  const url = "data:image/png;base64,AAAA";
  expect(clientToolDeclarations([declaration])).toEqual([declaration]);
  expect(clientToolValue({}, url, "Input").value).toBe(url);
  expect(clientToolValue({}, { note: "Data: 3 rows changed", encoded: "AAAA" }, "Output", true).value)
    .toEqual({ note: "Data: 3 rows changed", encoded: "AAAA" });
  for (const value of [url, "data:,hello%20world", "DATA:text/plain;charset=utf-8,hello"]) {
    expect(() => clientToolValue({}, { value }, "Output", true)).toThrow("data URL");
  }
});

test("client JSON and declarations enforce complexity and size limits", () => {
  for (const key of ["__proto__", "prototype", "constructor"]) {
    expect(() => clientJson({ [key]: null }, "Output")).toThrow("reserved property");
  }
  const deep = Array.from({ length: 25 }).reduce((child) => ({ child }), null as unknown);
  expect(() => clientJson(deep, "Output")).toThrow("too complex");
  expect(() => clientJson([Array(4096).fill(null), Array(4096).fill(null)], "Output")).toThrow("too complex");
  expect(() => clientJson("é".repeat(32768), "Output")).toThrow("64 KiB");
  expect(() => clientToolDeclarations(Array.from({ length: 17 }, (_, i) => ({ ...declaration, name: "local_" + i }))))
    .toThrow("between 1 and 16");
  expect(() => clientToolDeclarations([
    { ...declaration, description: "a".repeat(33000) },
    { ...declaration, name: "second", description: "a".repeat(33000) },
  ])).toThrow("64 KiB");
});
