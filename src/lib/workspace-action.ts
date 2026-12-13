import { z } from "zod";

const rowNumber = z
  .number()
  .int()
  .positive()
  .describe("One-based row in the visible table at the beginning of this turn");
const address = z.object({ row: rowNumber, columnId: z.string().min(1) });
const value = z.union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.null()]);

export const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("write"),
    cells: z.array(address.extend({ value })).min(1).max(1000),
  }),
  z.object({ action: z.literal("select"), start: address, end: address.optional() }),
  z.object({ action: z.literal("select_rows"), rows: z.array(rowNumber).min(1) }),
  z.object({
    action: z.enum([
      "select_all",
      "deselect",
      "clear_cells",
      "copy",
      "cut",
      "paste",
      "delete_selected_rows",
      "next_match",
      "previous_match",
      "close_search",
    ]),
  }),
  z.object({ action: z.literal("search"), query: z.string().min(1) }),
  z.object({
    action: z.literal("pin"),
    columnId: z.string(),
    side: z.enum(["start", "end", "none"]),
  }),
  z.object({
    action: z.literal("resize"),
    columnId: z.string(),
    width: z.number().int().min(60).max(800).nullable(),
  }),
  z.object({
    action: z.literal("move_column"),
    columnId: z.string(),
    afterColumnId: z.string().nullable(),
  }),
  z.object({ action: z.literal("edit_cell"), cell: address }),
  z.object({ action: z.literal("theme"), theme: z.enum(["dark", "light", "system"]) }),
  z.object({
    action: z.literal("open_table"),
    route: z.enum([
      "/",
      "/people",
      "/companies",
      "/articles",
      "/generate-demo",
      "/enrich-demo",
      "/filter-sort-demo",
    ]),
  }),
  z.object({ action: z.literal("append"), count: z.number().int().min(1).max(100) }),
  z.object({
    action: z.literal("height"),
    value: z.enum(["short", "medium", "tall", "extra-tall"]),
  }),
  z.object({ action: z.literal("visibility"), columnId: z.string(), visible: z.boolean() }),
]);
export type WorkspaceAction = z.infer<typeof actionSchema>;
