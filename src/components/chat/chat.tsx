"use client";
import type { captureGridTurn } from "@/lib/grid-actions";
import { actionSchema } from "@/lib/workspace-action";
import { createToolStream } from "@/lib/tool-stream";

import type { DataGridFeatures } from "@/lib/data-grid-features";
import type { ColumnDef } from "@tanstack/react-table";
import type { MessageStreamEvent } from "@/lib/tool-stream";
import { useEveAgent } from "eve/react";
import { KeyIcon, SparklesIcon, SquareIcon, ArrowUpIcon, XIcon } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";

import { useLocalStorage } from "@/hooks/use-local-storage";
import type {
  ColumnUpdate,
  ExistingColumn,
  ExistingFilter,
  ExistingSort,
} from "@/lib/assistant-schemas";
import {
  addFiltersPayloadSchema,
  addSortsInputSchema,
  deleteColumnsInputSchema,
  enrichCellsPayloadSchema,
  generateColumnsInputSchema,
  removeFiltersInputSchema,
  removeSortsInputSchema,
  updateColumnsInputSchema,
} from "@/lib/assistant-schemas";
import { columnDefinitionToColumnDef } from "@/lib/column-mapping";
import type { CellUpdate, DataGridRowData, FilterValue } from "@/lib/data-grid-types";
import { buildGridContext } from "@/lib/grid-context";
import type { SelectionContext } from "@/lib/selection-context";
import { useDataGridStore } from "@/stores/data-grid-store";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "../ui/input-group";
import { Shimmer } from "../ui/shimmer";
import { ApiKeyDialog, GATEWAY_API_KEY_STORAGE_KEY } from "./api-key-dialog";

/**
 * BYO-key transport: the stored gateway key rides as a bearer header on
 * every eve request (the channel verifier hands it to the dynamic model
 * resolver and the enrich_cells tool). Read from localStorage on every
 * request — eve captures this resolver once at store creation, so React
 * state would go stale.
 */
const resolveAuthHeaders = (): Readonly<Record<string, string>> => {
  if (typeof window === "undefined") {
    return {};
  }
  const key = window.localStorage.getItem(GATEWAY_API_KEY_STORAGE_KEY);
  return key !== null && key.length > 0 ? { authorization: `Bearer ${key}` } : {};
};

// -----------------------------------------------------------------------------
// Tool results -> grid callbacks
//
// eve streams every tool result as an `action.result` event whose
// `data.result` is `{ kind: "tool-result", toolName, output, isError? }`,
// where `output` is the tool's full `execute` return value. Each payload is
// zod-parsed against the shared schemas before touching the grid.
// -----------------------------------------------------------------------------

const toolResultEventSchema = z.object({
  data: z.object({
    result: z.object({
      isError: z.boolean().optional(),
      kind: z.literal("tool-result"),
      output: z.unknown(),
      toolName: z.string(),
    }),
    status: z.enum(["completed", "failed", "rejected"]),
  }),
  type: z.literal("action.result"),
});

/**
 * Auth-shaped failures: a 401 from the channel (keyless in prod), a
 * rejected gateway key at the model call, or a missing server key in dev.
 * All of them route back to the key dialog.
 */
const isAuthError = (error: Error): boolean =>
  /unauthorized|forbidden|authentication|api.?key|credential|401|403/iu.test(error.message);

interface ChatProps {
  startTurn: () => ReturnType<typeof captureGridTurn>;
  onColumnsGenerated?: (columns: ColumnDef<DataGridFeatures, DataGridRowData>[]) => number;
  onColumnsUpdated?: (updates: ColumnUpdate[]) => void;
  onColumnsDeleted?: (columnIds: string[]) => void;
  onDataEnriched?: (updates: CellUpdate[]) => void;
  onFiltersAdded?: (filters: { columnId: string; value: FilterValue }[]) => void;
  onFiltersRemoved?: (columnIds: string[]) => void;
  onFiltersCleared?: () => void;
  onSortsAdded?: (sorts: { columnId: string; desc: boolean }[]) => void;
  onSortsRemoved?: (columnIds: string[]) => void;
  onSortsCleared?: () => void;
  getSelectionContext?: () => SelectionContext | null;
  getExistingColumns?: () => ExistingColumn[];
  getExistingFilters?: () => ExistingFilter[];
  getExistingSorts?: () => ExistingSort[];
  hasSelection?: boolean;
  initialInput?: string;
}

type ToolResult = z.infer<typeof toolResultEventSchema>["data"]["result"];

/** Keep only completed, non-error tool results. */
const parseCompletedToolResult = (event: MessageStreamEvent): ToolResult | null => {
  const parsed = toolResultEventSchema.safeParse(event);
  if (!parsed.success) {
    return null;
  }
  const { status, result } = parsed.data.data;
  if (status !== "completed" || result.isError === true) {
    return null;
  }
  return result;
};

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

type ToolResultHandlers = Pick<
  ChatProps,
  | "onColumnsGenerated"
  | "onColumnsUpdated"
  | "onColumnsDeleted"
  | "onDataEnriched"
  | "onFiltersAdded"
  | "onFiltersRemoved"
  | "onFiltersCleared"
  | "onSortsAdded"
  | "onSortsRemoved"
  | "onSortsCleared"
> & {
  clearProgress: () => void;
  removeGeneratingCell: (cellKey: string) => void;
};

const applyGenerateColumns = (result: ToolResult, handlers: ToolResultHandlers): void => {
  const payload = generateColumnsInputSchema.safeParse(result.output);
  if (!payload.success) {
    return;
  }
  handlers.clearProgress();
  const { columns } = payload.data;
  if (handlers.onColumnsGenerated) {
    const count = handlers.onColumnsGenerated(columns.map(columnDefinitionToColumnDef));
    if (count) {
      toast.success(`Generated ${plural(count, "column")}`);
    } else {
      toast.error("No new columns were added.");
    }
  }
};

const applyUpdateColumns = (result: ToolResult, handlers: ToolResultHandlers): void => {
  const payload = updateColumnsInputSchema.safeParse(result.output);
  if (!payload.success) {
    return;
  }
  handlers.clearProgress();
  const { updates } = payload.data;
  if (updates.length > 0 && handlers.onColumnsUpdated) {
    handlers.onColumnsUpdated(updates);
    toast.success(`Updated ${plural(updates.length, "column")}`);
  }
};

const applyDeleteColumns = (result: ToolResult, handlers: ToolResultHandlers): void => {
  const payload = deleteColumnsInputSchema.safeParse(result.output);
  if (!payload.success) {
    return;
  }
  handlers.clearProgress();
  const { columnIds } = payload.data;
  if (columnIds.length > 0 && handlers.onColumnsDeleted) {
    handlers.onColumnsDeleted(columnIds);
  }
};

const applyEnrichCells = (result: ToolResult, handlers: ToolResultHandlers): void => {
  const payload = enrichCellsPayloadSchema.safeParse(result.output);
  if (!payload.success) {
    return;
  }
  handlers.clearProgress();
  const { updates, failures } = payload.data;
  if (updates.length > 0 && handlers.onDataEnriched) {
    handlers.onDataEnriched(
      updates.map((update) => ({
        columnId: update.columnId,
        rowIndex: update.rowIndex,
        value: update.value,
      })),
    );
  }
  // Clear the spinner state for every cell the tool reported on
  for (const cell of [...updates, ...failures]) {
    handlers.removeGeneratingCell(`${cell.rowIndex}:${cell.columnId}`);
  }
  if (failures.length > 0) {
    toast.error(`Failed to enrich ${plural(failures.length, "cell")}`);
  }
};

const applyAddFilters = (result: ToolResult, handlers: ToolResultHandlers): void => {
  // Parse through schema to apply transforms (cleans malformed values)
  const payload = addFiltersPayloadSchema.safeParse(result.output);
  if (!payload.success) {
    return;
  }
  handlers.clearProgress();
  const { filters } = payload.data;
  if (filters.length > 0 && handlers.onFiltersAdded) {
    handlers.onFiltersAdded(
      filters.map((f) => ({
        columnId: f.columnId,
        value: {
          endValue: f.endValue,
          operator: f.operator,
          value: f.value,
        },
      })),
    );
    toast.success(`Added ${plural(filters.length, "filter")}`);
  }
};

const applyRemoveFilters = (result: ToolResult, handlers: ToolResultHandlers): void => {
  const payload = removeFiltersInputSchema.safeParse(result.output);
  if (!payload.success) {
    return;
  }
  handlers.clearProgress();
  const { columnIds } = payload.data;
  if (columnIds.length > 0 && handlers.onFiltersRemoved) {
    handlers.onFiltersRemoved(columnIds);
    toast.success(`Removed ${plural(columnIds.length, "filter")}`);
  }
};

const applyClearFilters = (handlers: ToolResultHandlers): void => {
  handlers.clearProgress();
  if (handlers.onFiltersCleared) {
    handlers.onFiltersCleared();
    toast.success("Cleared all filters");
  }
};

const applyAddSorts = (result: ToolResult, handlers: ToolResultHandlers): void => {
  const payload = addSortsInputSchema.safeParse(result.output);
  if (!payload.success) {
    return;
  }
  handlers.clearProgress();
  const { sorts } = payload.data;
  if (sorts.length > 0 && handlers.onSortsAdded) {
    handlers.onSortsAdded(
      sorts.map((sort) => ({ columnId: sort.columnId, desc: sort.direction === "desc" })),
    );
    toast.success(`Added ${plural(sorts.length, "sort")}`);
  }
};

const applyRemoveSorts = (result: ToolResult, handlers: ToolResultHandlers): void => {
  const payload = removeSortsInputSchema.safeParse(result.output);
  if (!payload.success) {
    return;
  }
  handlers.clearProgress();
  const { columnIds } = payload.data;
  if (columnIds.length > 0 && handlers.onSortsRemoved) {
    handlers.onSortsRemoved(columnIds);
    toast.success(`Removed sorting from ${plural(columnIds.length, "column")}`);
  }
};

const applyClearSorts = (handlers: ToolResultHandlers): void => {
  handlers.clearProgress();
  if (handlers.onSortsCleared) {
    handlers.onSortsCleared();
    toast.success("Cleared all sorting");
  }
};

const applyToolResultToGrid = (result: ToolResult, handlers: ToolResultHandlers): void => {
  switch (result.toolName) {
    case "generate_columns": {
      applyGenerateColumns(result, handlers);
      break;
    }
    case "update_columns": {
      applyUpdateColumns(result, handlers);
      break;
    }
    case "delete_columns": {
      applyDeleteColumns(result, handlers);
      break;
    }
    case "enrich_cells": {
      applyEnrichCells(result, handlers);
      break;
    }
    case "add_filters": {
      applyAddFilters(result, handlers);
      break;
    }
    case "remove_filters": {
      applyRemoveFilters(result, handlers);
      break;
    }
    case "clear_filters": {
      applyClearFilters(handlers);
      break;
    }
    case "add_sorts": {
      applyAddSorts(result, handlers);
      break;
    }
    case "remove_sorts": {
      applyRemoveSorts(result, handlers);
      break;
    }
    case "clear_sorts": {
      applyClearSorts(handlers);
      break;
    }
    default: {
      break;
    }
  }
};

export const Chat = ({
  startTurn,
  onColumnsGenerated,
  onColumnsUpdated,
  onFiltersAdded,
  onFiltersRemoved,
  onFiltersCleared,
  onSortsAdded,
  onSortsRemoved,
  onSortsCleared,
  getSelectionContext,
  getExistingColumns,
  getExistingFilters,
  getExistingSorts,
  hasSelection = false,
  initialInput = "",
}: ChatProps) => {
  // Use Zustand store for generating cells state
  const { setGeneratingCells, removeGeneratingCell } = useDataGridStore();
  // AI Prompt state
  const [input, setInput] = useState(initialInput);
  const [progress, setProgress] = useState<string | null>(null);
  const [showApiKeyModal, setShowApiKeyModal] = useState(false);
  const [apiKey, , removeApiKey] = useLocalStorage(GATEWAY_API_KEY_STORAGE_KEY, "");

  const turn = useRef<ReturnType<typeof captureGridTurn> | null>(null);
  const applyToolResult = useCallback(
    (incoming: MessageStreamEvent): void => {
      const result = parseCompletedToolResult(incoming);
      if (result === null) {
        return;
      }
      if (result.toolName === "edit_grid") {
        const parsed = actionSchema.safeParse(result.output);
        if (parsed.success) {
          turn.current?.run(parsed.data);
        }
        return;
      }
      applyToolResultToGrid(result, {
        clearProgress: () => setProgress(null),
        onColumnsDeleted: turn.current?.deleteColumns,
        onColumnsGenerated,
        onColumnsUpdated,
        onDataEnriched: turn.current?.enrich,
        onFiltersAdded,
        onFiltersCleared,
        onFiltersRemoved,
        onSortsAdded,
        onSortsCleared,
        onSortsRemoved,
        removeGeneratingCell,
      });
    },
    [
      onColumnsGenerated,
      onColumnsUpdated,
      onFiltersAdded,
      onFiltersRemoved,
      onFiltersCleared,
      onSortsAdded,
      onSortsRemoved,
      onSortsCleared,
      removeGeneratingCell,
    ],
  );

  const stream = useMemo(() => createToolStream(), []);
  const agent = useEveAgent({
    headers: resolveAuthHeaders,
    onError: (error) => {
      setProgress(null);
      setGeneratingCells(new Set());
      if (isAuthError(error)) {
        removeApiKey();
        toast.error("Invalid API key. Please enter a valid Vercel Gateway API key.");
        setShowApiKeyModal(true);
      } else {
        toast.error(error.message || "Something went wrong");
      }
    },
    onEvent: (event) => stream(event, applyToolResult),
    // The turn is over (success, failure or cancellation): drop the shimmer and
    // any cell spinners the enrich flow left behind (e.g. the model never called
    // enrich_cells, or the turn errored mid-flight).
    onFinish: () => {
      setProgress(null);
      setGeneratingCells(new Set());
    },
  });
  const { status } = agent;

  const [dismissed, setDismissed] = useState("");
  const last = agent.messages.at(-1);
  const answer =
    last?.role === "assistant" && last.id !== dismissed
      ? last.parts.map((part) => (part.type === "text" ? part.text : "")).join("")
      : "";
  const isLoading = status !== "idle";

  const needsKey = !apiKey && process.env.NODE_ENV !== "development";

  const handleTextareaFocus = () => {
    // Skip modal in local dev (env var handles auth server-side)
    if (needsKey) {
      setShowApiKeyModal(true);
    }
  };

  const handleSubmit = useCallback(
    (e: { preventDefault: () => void }) => {
      e.preventDefault();
      if (isLoading) {
        return;
      }
      if (!input.trim() && !hasSelection) {
        return;
      }
      if (needsKey) {
        setShowApiKeyModal(true);
        return;
      }

      const selection = getSelectionContext?.() ?? null;
      const snapshot = startTurn();
      turn.current = snapshot;

      // Set generating cells before sending. Per-cell streaming is gone
      // (enrich_cells returns one batch), so this is a coarse spinner the
      // tool result (or turn end) clears.
      if (selection) {
        const cellKeys = snapshot.keys;
        setGeneratingCells(cellKeys);
        setProgress(`Working on ${cellKeys.size} cell${cellKeys.size === 1 ? "" : "s"}...`);
      } else {
        setProgress("Processing...");
      }

      // Single-turn semantics (the old `setMessages([])`): every submit
      // starts a fresh session; state arrives via clientContext anyway.
      agent.newSession();
      const send = async () => {
        try {
          await agent.send(input.trim() || "Enrich selected cells", {
            clientContext: {
              view: snapshot.context,
              ...buildGridContext({
                columns: getExistingColumns?.() ?? [],
                filters: getExistingFilters?.() ?? [],
                selection,
                sorts: getExistingSorts?.() ?? [],
              }),
            },
          });
        } catch {
          // failures surface via status/error/onError
        }
      };
      void send();
      setInput("");
    },
    [
      input,
      isLoading,
      hasSelection,
      needsKey,
      agent,
      startTurn,
      getSelectionContext,
      getExistingColumns,
      getExistingFilters,
      getExistingSorts,
      setGeneratingCells,
    ],
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if ((input.trim() || hasSelection) && !isLoading) {
        handleSubmit(e);
      }
    }
  };

  return (
    <>
      <div className="grid-instruction" data-grid-chat>
        {answer && last && (
          <output className="agent-answer absolute top-full left-2 z-30 max-w-[min(36rem,96vw)] border shadow-lg">
            <button
              className="float-right ml-2"
              type="button"
              onClick={() => setDismissed(last.id)}
              aria-label="Dismiss answer"
            >
              <XIcon size={14} />
            </button>
            {answer}
          </output>
        )}
        <div className="agent-strip">
          <strong>
            <SparklesIcon size={14} />
            {hasSelection ? "Selection" : "Table"}
          </strong>
          {(hasSelection
            ? [
                ["Fill gaps", "Fill only missing selected cells based on their rows."],
                ["Clean up", "Standardize spelling and capitalization in selected cells."],
                ["Summarize", "Summarize the selected cells without changing any data."],
              ]
            : [
                ["Add rows", "Append 5 blank rows."],
                [
                  "Build tracker",
                  "Create a project tracker with task, owner, due date and status columns and five example rows.",
                ],
                ["Reset view", "Clear filters and sorting."],
              ]
          ).map(([label, task]) => (
            <button
              type="button"
              key={label}
              disabled={isLoading}
              onClick={() => setInput(task ?? "")}
            >
              {label}
            </button>
          ))}
        </div>
        {progress && !answer && (
          <div
            className="absolute top-full left-2 z-30 rounded-md border bg-background px-3 py-1 shadow-sm"
            aria-live="polite"
          >
            <Shimmer className="text-xs">{progress}</Shimmer>
          </div>
        )}
        <form className="min-w-0 flex-1" onSubmit={handleSubmit}>
          <InputGroup className="rounded-xl shadow-none">
            <InputGroupTextarea
              rows={1}
              aria-label="Grid instruction"
              className="min-h-8 max-h-24 text-sm"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onFocus={handleTextareaFocus}
              onKeyDown={handleKeyDown}
              placeholder={
                hasSelection ? "Transform selected cells…" : "Add columns, filter or sort…"
              }
              disabled={isLoading}
            />
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                variant="outline"
                className="rounded-full"
                size="icon-xs"
                type="button"
                aria-label="Set API key"
                onClick={() => setShowApiKeyModal(true)}
              >
                <KeyIcon className="size-3" />
              </InputGroupButton>
              {isLoading ? (
                <InputGroupButton size="icon-xs" aria-label="Stop" onClick={() => agent.cancel()}>
                  <SquareIcon size={12} />
                </InputGroupButton>
              ) : (
                <InputGroupButton
                  aria-label={input.trim() ? "Run instruction" : "Enrich selected cells"}
                  variant="default"
                  className="ml-auto rounded-md bg-agent text-background hover:bg-agent/90"
                  size="icon-xs"
                  type="submit"
                  disabled={(!input.trim() && !hasSelection) || isLoading}
                >
                  <ArrowUpIcon className="size-3.5" />
                </InputGroupButton>
              )}
            </InputGroupAddon>
          </InputGroup>
        </form>
      </div>
      <ApiKeyDialog open={showApiKeyModal} onOpenChange={setShowApiKeyModal} />
    </>
  );
};
