import { workflowTool } from "../../sandbox/builtin-tools.js";
const PROGRAM = Symbol.for("teve.workflow-program");
export const programOptions = (definition) => definition[PROGRAM];
export function programDefinition(options, description) {
    return Object.assign(workflowTool("program", {
        description,
        inputSchema: {
            type: "object",
            properties: { js: { type: "string", description: "The JavaScript function body, without a function declaration." } },
            required: ["js"],
            additionalProperties: false,
        },
        execute() { throw new Error("The session workflow runs this program."); },
    }), { [PROGRAM]: options });
}
