// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/execution/catalog/signatures.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { connectionToolName } from "../../shared/connection-ownership.js";
import { serializeInputSchema, serializeOutputSchema, } from "../../../../sandbox/shims/tools.js";
import { isIdentifier, renderOutputType, renderToolSignature } from "../../tools/signature.js";
export function entrySignature(definition, inputSchema = serializeInputSchema(definition.inputSchema)) {
    return renderToolSignature({
        inputSchema,
        name: definition.name,
        outputSchema: serializeOutputSchema(definition.outputSchema),
    });
}
export function connectionToolSignature(connection, tool) {
    return renderToolSignature({
        inputSchema: tool.inputSchema,
        name: connectionToolName(connection.connectionName, tool.name),
        outputSchema: tool.outputSchema,
    });
}
export function programOutputNote(definition) {
    const type = renderOutputType(serializeOutputSchema(definition.outputSchema));
    if (type === undefined)
        return undefined;
    const { name } = definition;
    const tool = isIdentifier(name) ? `tools.${name}` : `tools[${JSON.stringify(name)}]`;
    return `In workflow programs, ${tool}(input) resolves to: ${type}`;
}
