"use client";
import { createStore, useStore } from "zustand";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { useAsRef } from "@/hooks/use-as-ref";
import { captureGridTurn, captureKeys, isUserColumn } from "@/lib/grid-actions";

import type { DataGridFeatures } from "@/lib/data-grid-features";
import type { ColumnDef, RowData } from "@tanstack/react-table";
import * as React from "react";
import { DataGrid } from "@/components/data-grid/data-grid";
import { getDataGridAddColumn } from "@/components/data-grid/data-grid-add-column";
import { DataGridFilterMenu } from "@/components/data-grid/data-grid-filter-menu";
import { DataGridKeyboardShortcuts } from "@/components/data-grid/data-grid-keyboard-shortcuts";
import { DataGridRowHeightMenu } from "@/components/data-grid/data-grid-row-height-menu";
import { DataGridSortMenu } from "@/components/data-grid/data-grid-sort-menu";
import { DataGridViewMenu } from "@/components/data-grid/data-grid-view-menu";
import { useDataGrid } from "@/hooks/use-data-grid";
import { Chat } from "@/components/chat/chat";
import type {
  CellOpts,
  CellSelectOption,
  DataGridRowData,
  FilterValue,
} from "@/lib/data-grid-types";
import { getCellOptions, isCellVariant } from "@/lib/data-grid-types";
import { filterValueSchema } from "@/lib/data-grid-filters";
import type { ColumnUpdate } from "@/lib/assistant-schemas";
import type { SelectionContext } from "@/lib/selection-context";
import { getCellKey, parseCellKey } from "@/lib/data-grid";
import { useDataGridStore } from "@/stores/data-grid-store";

const sleep = (ms: number) =>
  // oxlint-disable-next-line promise/avoid-new -- a timer has no promise form
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/** Creates a CellOpts config for a given variant */
const createCellConfig = (variant: CellOpts["variant"]): CellOpts => {
  switch (variant) {
    case "select": {
      return { options: [], variant: "select" };
    }
    case "multi-select": {
      return { options: [], variant: "multi-select" };
    }
    case "number": {
      return { variant: "number" };
    }
    case "file": {
      return { variant: "file" };
    }
    case "long-text": {
      return { variant: "long-text" };
    }
    case "checkbox": {
      return { variant: "checkbox" };
    }
    case "date": {
      return { variant: "date" };
    }
    case "url": {
      return { variant: "url" };
    }
    default: {
      return { variant: "short-text" };
    }
  }
};

export interface DataGridContainerProps<T extends DataGridRowData> {
  initialData: T[];
  initialColumns: ColumnDef<DataGridFeatures, T>[];
  getRowId: (row: T, index: number) => string;
  createNewRow: () => T;
  createNewRows: (count: number) => T[];
  pinnedColumns: string[];
  defaultColumnId: string;
  initialChatInput?: string;
}

/**
 * `ColumnDef<DataGridFeatures, T>` is a union (accessor-key / accessor-fn / display / group) and
 * spreading a union member widens it past every variant, so TS cannot see that
 * an edited copy is still the same kind of column. Only `header`/`meta` ever
 * change here, which never alters the variant — this is the one place that is
 * restated.
 */
// SAFETY: only `header`/`meta` are patched, and neither participates in the
// accessor-key / accessor-fn / display / group discrimination — the spread
// result is the same union member `column` already was.
const withColumnPatch = <T extends RowData>(
  column: ColumnDef<DataGridFeatures, T>,
  patch: Partial<Pick<ColumnDef<DataGridFeatures, T>, "header" | "meta">>,
): ColumnDef<DataGridFeatures, T> => ({ ...column, ...patch }) as ColumnDef<DataGridFeatures, T>;

// Eve may deliver several results before React renders. Both manual and agent
// actions use the same synchronous store so the next edit sees the prior one.
const useGridList = <T,>(initial: T[]) => {
  const store = React.useMemo(() => createStore<T[]>(() => initial), [initial]);
  const value = useStore(store);
  const setValue = React.useCallback(
    (next: React.SetStateAction<T[]>) => store.setState(next, true),
    [store],
  );
  return { value, setValue, read: store.getState };
};

export const DataGridContainer = <T extends DataGridRowData>({
  initialData,
  initialColumns,
  getRowId,
  createNewRow,
  createNewRows,
  pinnedColumns,
  defaultColumnId,
  initialChatInput,
}: DataGridContainerProps<T>) => {
  const { value: data, setValue: setData, read: readData } = useGridList(initialData);
  const { value: columns, setValue: setColumns, read: readColumns } = useGridList(initialColumns);

  const onColumnUpdate = React.useCallback(
    (
      columnId: string,
      updates: Partial<{
        label: string;
        variant: CellOpts["variant"];
        prompt: string;
        options: CellSelectOption[];
      }>,
    ) => {
      setColumns((prev) =>
        prev.map((col): ColumnDef<DataGridFeatures, T> => {
          if (col.id !== columnId) {
            return col;
          }

          const currentMeta = col.meta ?? {};
          const currentCell = currentMeta.cell ?? { variant: "short-text" as const };

          // If variant is changing, create new cell config; otherwise keep current
          let newCell: CellOpts =
            updates.variant && updates.variant !== currentCell.variant
              ? createCellConfig(updates.variant)
              : currentCell;

          // If options are provided and this is a select type, update them
          if (
            updates.options !== undefined &&
            (newCell.variant === "select" || newCell.variant === "multi-select")
          ) {
            newCell = { ...newCell, options: updates.options };
          }

          return withColumnPatch(col, {
            header: updates.label ?? col.header,
            meta: {
              ...currentMeta,
              cell: newCell,
              label: updates.label ?? currentMeta.label,
              prompt: updates.prompt ?? currentMeta.prompt,
            },
          });
        }),
      );
    },
    [setColumns],
  );

  const onColumnDelete = React.useCallback(
    (columnId: string) => {
      setColumns((prev) => prev.filter((col) => col.id !== columnId));
    },
    [setColumns],
  );

  const onColumnAdd = React.useCallback(
    (addConfig: {
      label: string;
      variant: CellOpts["variant"];
      prompt: string;
      options?: CellSelectOption[];
      insertAfterColumnId?: string;
    }) => {
      const newId = `column_${Date.now()}`;

      // Create cell config with options if provided for select types
      let cellConfig = createCellConfig(addConfig.variant);
      if (
        addConfig.options &&
        (cellConfig.variant === "select" || cellConfig.variant === "multi-select")
      ) {
        cellConfig = { ...cellConfig, options: addConfig.options };
      }

      const newColumn: ColumnDef<DataGridFeatures, T> = {
        accessorKey: newId,
        header: addConfig.label,
        id: newId,
        meta: {
          cell: cellConfig,
          label: addConfig.label,
          prompt: addConfig.prompt || undefined,
        },
      };

      setColumns((prev) => {
        if (!addConfig.insertAfterColumnId) {
          return [...prev, newColumn];
        }
        const idx = prev.findIndex((col) => col.id === addConfig.insertAfterColumnId);
        if (idx === -1) {
          return [...prev, newColumn];
        }
        const result = [...prev];
        result.splice(idx + 1, 0, newColumn);
        return result;
      });

      // Initialize the new column data in all existing rows
      setData((prev) =>
        prev.map((row) => ({
          ...row,
          [newId]: "",
        })),
      );
    },
    [setData, setColumns],
  );

  const setSelectionState = useDataGridStore((state) => state.setSelectionState);

  const onEnrichColumn = React.useCallback(
    (columnId: string, prompt: string) => {
      // Persist the prompt so the enrich agent reads it from column meta,
      // then select the whole column so the chat's Enrich action targets it.
      onColumnUpdate(columnId, { prompt });
      const selectedCells = new Set(data.map((_, rowIndex) => getCellKey(rowIndex, columnId)));
      setSelectionState({
        isSelecting: false,
        selectedCells,
        selectionRange: null,
      });
    },
    [data, onColumnUpdate, setSelectionState],
  );

  const effectiveColumns = React.useMemo(() => [...columns, getDataGridAddColumn<T>()], [columns]);

  const { table, tableMeta, hasSelection, onScrollToRow, ...dataGridProps } = useDataGrid<T>({
    columns: effectiveColumns,
    data,
    enablePaste: true,
    enableSearch: true,
    getRowId,
    initialState: {
      columnPinning: {
        end: ["add-column"],
        start: pinnedColumns,
      },
    },
    onColumnAdd,
    onColumnDelete,
    onColumnUpdate,
    onDataChange: setData,
    onEnrichColumn,
    // No onFilesDelete: files live in memory as blob URLs; the file cell
    // revokes them and updates the row itself. Wire this up when uploads
    // persist to real storage.
    onFilesUpload: async ({ files }) => {
      await sleep(800);
      return files.map((file) => ({
        id: crypto.randomUUID(),
        name: file.name,
        size: file.size,
        type: file.type,
        url: URL.createObjectURL(file),
      }));
    },
    onRowAdd: () => {
      setData((prev) => [...prev, createNewRow()]);
      return { columnId: defaultColumnId, rowIndex: data.length };
    },
    onRowsAdd: (count) => {
      setData((prev) => [...prev, ...createNewRows(count)]);
    },
    onRowsDelete: (rows) => {
      setData((prev) => prev.filter((row) => !rows.includes(row)));
    },
  });

  const onColumnsGenerated = React.useCallback(
    (newColumns: ColumnDef<DataGridFeatures, DataGridRowData>[]) => {
      const existingIds = new Set(readColumns().map((col) => col.id));
      const columnsToAdd = newColumns.filter((col) => {
        if (!col.id || !isUserColumn(col.id) || existingIds.has(col.id)) {
          return false;
        }
        existingIds.add(col.id);
        return true;
      });
      // Add new columns
      // SAFETY: columns generated by the assistant describe a runtime schema:
      // they are accessor-key defs over string keys, so they address `T`
      // correctly but cannot be proven to — `T` is nominal and these are built
      // from a tool result. This is the boundary where generated columns enter
      // typed state.
      setColumns((prev) => [...prev, ...(columnsToAdd as ColumnDef<DataGridFeatures, T>[])]);

      // Accessor keys already resolve missing properties as undefined. Leaving
      // untouched rows intact preserves their identities for the next action.
      return columnsToAdd.length;
    },
    [readColumns, setColumns],
  );

  const router = useRouter();
  const { setTheme } = useTheme();
  const controls = useAsRef({
    readColumns,
    readData,
    setData,
    removeColumns: (ids: Set<string>) => {
      setColumns((prev) => prev.filter((col) => !col.id || !ids.has(col.id)));
      tableMeta.onSelectionClear?.();
    },
    table,
    meta: tableMeta,
    scroll: onScrollToRow,
    search: dataGridProps.searchState,
    append: (count: number) => {
      const added = createNewRows(count);
      setData((prev) => [...prev, ...added]);
      return added;
    },
    navigate: (route: string) => router.push(route),
    setTheme,
  });
  const startTurn = React.useCallback(() => captureGridTurn(() => controls.current), [controls]);
  const onColumnsUpdated = React.useCallback(
    (updates: ColumnUpdate[]) => {
      for (const update of updates) {
        if (!isUserColumn(update.columnId)) {
          continue;
        }
        onColumnUpdate(update.columnId, {
          label: update.label,
          prompt: update.prompt,
          variant: isCellVariant(update.variant) ? update.variant : undefined,
        });
        // Handle options update for select/multi-select
        if (update.options) {
          setColumns((prev) =>
            prev.map((col): ColumnDef<DataGridFeatures, T> => {
              if (col.id !== update.columnId) {
                return col;
              }
              const currentMeta = col.meta ?? {};
              const currentCell = currentMeta.cell;
              if (
                currentCell &&
                (currentCell.variant === "select" || currentCell.variant === "multi-select")
              ) {
                return withColumnPatch(col, {
                  meta: {
                    ...currentMeta,
                    cell: {
                      ...currentCell,
                      options: update.options ?? currentCell.options,
                    },
                  },
                });
              }
              return col;
            }),
          );
        }
      }
    },
    [onColumnUpdate, setColumns],
  );

  const getExistingColumns = React.useCallback(
    () =>
      columns
        .filter((col) => col.id && isUserColumn(col.id))
        .map((col) => {
          const { meta } = col;
          return {
            id: col.id ?? "",
            label: meta?.label ?? col.id ?? "",
            options: getCellOptions(meta?.cell),
            prompt: meta?.prompt,
            variant: meta?.cell?.variant ?? "short-text",
          };
        }),
    [columns],
  );

  // Filter and sort state from store
  const { columnFilters, setColumnFilters, sorting, setSorting } = useDataGridStore();

  const getExistingFilters = React.useCallback(
    () =>
      columnFilters.map((f) => {
        const parsed = filterValueSchema.safeParse(f.value);
        const filterValue = parsed.success ? parsed.data : undefined;
        return {
          columnId: f.id,
          operator: filterValue?.operator ?? "contains",
          value: filterValue?.value,
        };
      }),
    [columnFilters],
  );

  const getExistingSorts = React.useCallback(
    () =>
      sorting.map((s) => ({
        columnId: s.id,
        direction: s.desc ? ("desc" as const) : ("asc" as const),
      })),
    [sorting],
  );

  const onFiltersAdded = React.useCallback(
    (filters: { columnId: string; value: FilterValue }[]) => {
      const newFilters = [...columnFilters];
      for (const filter of filters) {
        // Remove any existing filter for this column
        const idx = newFilters.findIndex((f) => f.id === filter.columnId);
        if (idx !== -1) {
          newFilters.splice(idx, 1);
        }
        // Add the new filter
        newFilters.push({ id: filter.columnId, value: filter.value });
      }
      setColumnFilters(newFilters);
    },
    [columnFilters, setColumnFilters],
  );

  const onFiltersRemoved = React.useCallback(
    (columnIds: string[]) => {
      setColumnFilters(columnFilters.filter((f) => !columnIds.includes(f.id)));
    },
    [columnFilters, setColumnFilters],
  );

  const onFiltersCleared = React.useCallback(() => {
    setColumnFilters([]);
  }, [setColumnFilters]);

  const onSortsAdded = React.useCallback(
    (sorts: { columnId: string; desc: boolean }[]) => {
      const newSorts = [...sorting];
      for (const sort of sorts) {
        // Remove any existing sort for this column
        const idx = newSorts.findIndex((s) => s.id === sort.columnId);
        if (idx !== -1) {
          newSorts.splice(idx, 1);
        }
        // Add the new sort
        newSorts.push({ desc: sort.desc, id: sort.columnId });
      }
      setSorting(newSorts);
    },
    [sorting, setSorting],
  );

  const onSortsRemoved = React.useCallback(
    (columnIds: string[]) => {
      setSorting(sorting.filter((s) => !columnIds.includes(s.id)));
    },
    [sorting, setSorting],
  );

  const onSortsCleared = React.useCallback(() => {
    setSorting([]);
  }, [setSorting]);

  const getSelectionContext = React.useCallback((): SelectionContext | null => {
    const keys = captureKeys(table);
    if (!keys.size) {
      return null;
    }

    const selectedCells: { rowIndex: number; columnId: string }[] = [];
    const rowSet = new Set<number>();
    const colSet = new Set<string>();

    for (const cellKey of keys) {
      const { rowIndex: visibleIndex, columnId } = parseCellKey(cellKey);
      const rowIndex = table.getRowModel().rows[visibleIndex]?.index;
      if (rowIndex === undefined) {
        continue;
      }
      selectedCells.push({ columnId, rowIndex });
      rowSet.add(rowIndex);
      colSet.add(columnId);
    }

    const rows = [...rowSet].toSorted((a, b) => a - b);
    const cols = [...colSet];

    // Build row data for context-aware generation
    const rowData: NonNullable<SelectionContext["rowData"]> = {};
    for (const rowIndex of rows) {
      const row = data[rowIndex];
      if (row) {
        rowData[rowIndex] = row;
      }
    }

    return {
      bounds: {
        columns: cols,
        maxRow: rows.at(-1) ?? 0,
        minRow: rows[0] ?? 0,
      },
      // Include ALL columns for context, not just selected ones
      currentColumns: columns
        .filter((col) => col.id && isUserColumn(col.id))
        .map((col) => {
          const { meta } = col;
          return {
            id: col.id ?? "",
            label: meta?.label ?? col.id ?? "",
            options: getCellOptions(meta?.cell),
            prompt: meta?.prompt,
            variant: meta?.cell?.variant ?? "short-text",
          };
        }),
      rowData,
      selectedCells,
    };
  }, [columns, data, table]);

  return (
    <>
      <div
        role="toolbar"
        aria-orientation="horizontal"
        className="flex min-w-0 items-center gap-2 justify-self-end p-2 [grid-area:toolbar] max-sm:gap-1 max-sm:[&_button]:text-[0px] max-sm:[&_button]:gap-0 max-sm:[&_button]:px-2"
      >
        <DataGridFilterMenu table={table} align="end" />
        <DataGridSortMenu table={table} align="end" />
        <DataGridRowHeightMenu table={table} align="end" />
        <DataGridViewMenu table={table} align="end" />
      </div>
      <div className="flex min-w-0 min-h-0 flex-col border-t [grid-area:main]">
        <Chat
          selectedCount={tableMeta.selectionState?.selectedCells.size ?? 0}
          onCopy={() => tableMeta.onCellsCopy?.()}
          onDeselect={() => tableMeta.onSelectionClear?.()}
          startTurn={startTurn}
          onColumnsGenerated={onColumnsGenerated}
          onColumnsUpdated={onColumnsUpdated}
          onFiltersAdded={onFiltersAdded}
          onFiltersRemoved={onFiltersRemoved}
          onFiltersCleared={onFiltersCleared}
          onSortsAdded={onSortsAdded}
          onSortsRemoved={onSortsRemoved}
          onSortsCleared={onSortsCleared}
          getSelectionContext={getSelectionContext}
          getExistingColumns={getExistingColumns}
          getExistingFilters={getExistingFilters}
          getExistingSorts={getExistingSorts}
          hasSelection={hasSelection || Boolean(dataGridProps.focusedCell)}
          initialInput={initialChatInput}
        />
        <DataGrid
          {...dataGridProps}
          table={table}
          tableMeta={tableMeta}
          hasSelection={hasSelection}
          className="min-h-0 flex-1 [&>[data-slot=grid]]:max-h-full! [&>[data-slot=grid]]:rounded-none [&>[data-slot=grid]]:border-0 [&_[data-slot=grid-footer]]:mt-16"
        />
        <DataGridKeyboardShortcuts enableSearch={!!dataGridProps.searchState} />
      </div>
    </>
  );
};
