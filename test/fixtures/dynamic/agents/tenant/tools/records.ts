import { defineDynamic, defineTool } from "@nautilusengineering/teve/tools";
import { z } from "zod";

export default defineDynamic((ctx) =>
  ctx.session.name === "quiet"
    ? null
    : {
        read_record: defineTool({
          description: `Read a record of ${ctx.session.name}.`,
          inputSchema: z.object({ id: z.string() }),
          execute: ({ id }, tool) => ({ id, tenant: ctx.session.name, session: tool.sessionId }),
        }),
      }
);
