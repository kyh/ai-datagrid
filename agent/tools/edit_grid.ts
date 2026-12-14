import { z } from "zod";
import { defineTool } from "eve/tools";
import { actionSchema } from "../../src/lib/workspace-action";

export default defineTool({
  description:
    "Edit cells by visible row number, select ranges, edit the selection, use clipboard or search, organize columns, add or remove rows, change table or theme. Row numbers start at 1. Use null to clear a cell, reset width or move a column first. Clipboard, navigation and row deletion require review.",
  inputSchema: z.object({ command: z.union(actionSchema.options) }),
  outputSchema: actionSchema,
  execute: ({ command }) => command,
  toModelOutput: () => ({
    type: "text",
    value: "Requested in the interface. Any approval is pending user review.",
  }),
});
