import type { TableMeta } from "@tanstack/react-table";
import { toast } from "sonner";
import { coercePastedValue, getEmptyCellValue } from "@/hooks/use-data-grid";
import { getCellKey, parseCellKey } from "@/lib/data-grid";
import type { DataGridTable, DataGridFeatures } from "@/lib/data-grid-features";
import type {
  CellOpts,
  CellPosition,
  CellUpdate,
  CellValue,
  DataGridRowData,
  SearchState,
} from "@/lib/data-grid-types";
import type { WorkspaceAction } from "@/lib/workspace-action";
import { useDataGridStore } from "@/stores/data-grid-store";

export const isUserColumn = (id: string) =>
  Boolean(id) &&
  !["index", "select", "actions", "add-column", "__proto__", "constructor", "prototype"].includes(
    id,
  );

export const normalizeWrite = (value: CellValue, opts?: CellOpts): CellValue => {
  if (value === null) {
    return getEmptyCellValue(opts?.variant);
  }
  if (value === undefined || opts?.variant === "file") {
    return;
  }
  if (!opts || opts.variant === "short-text" || opts.variant === "long-text") {
    return String(value);
  }
  if (opts.variant === "url" && value && !/^https?:\/\//iu.test(String(value))) {
    return;
  }
  const parsed = coercePastedValue(
    Array.isArray(value) ? JSON.stringify(value) : String(value),
    opts,
  );
  if (parsed.skip) {
    return;
  }
  if (opts.variant === "number" && parsed.value !== null && !Number.isFinite(parsed.value)) {
    return;
  }
  return parsed.value;
};

export const rangeCells = (columns: string[], start: CellPosition, end: CellPosition) => {
  const first = columns.indexOf(start.columnId);
  const last = columns.indexOf(end.columnId);
  const cells = new Set<string>();
  if (first === -1 || last === -1) {
    return cells;
  }
  const selected = columns.slice(Math.min(first, last), Math.max(first, last) + 1);
  for (
    let row = Math.min(start.rowIndex, end.rowIndex);
    row <= Math.max(start.rowIndex, end.rowIndex);
    row += 1
  ) {
    for (const id of selected) {
      cells.add(getCellKey(row, id));
    }
  }
  return cells;
};

export const captureKeys = <T extends DataGridRowData>(table: DataGridTable<T>) => {
  const { rowSelection, selectionState, focusedCell } = useDataGridStore.getState();
  const ids = table
    .getVisibleLeafColumns()
    .map((column) => column.id)
    .filter(isUserColumn);
  // Row checkboxes track stable row ids, even after a sort.
  if (Object.values(rowSelection).some(Boolean)) {
    const keys = new Set<string>();
    for (const [i, row] of table.getRowModel().rows.entries()) {
      if (rowSelection[row.id]) {
        for (const id of ids) {
          keys.add(getCellKey(i, id));
        }
      }
    }
    return keys;
  }
  if (selectionState.selectedCells.size) {
    return new Set(
      [...selectionState.selectedCells].filter((key) => ids.includes(parseCellKey(key).columnId)),
    );
  }
  return new Set(
    focusedCell && ids.includes(focusedCell.columnId)
      ? [getCellKey(focusedCell.rowIndex, focusedCell.columnId)]
      : [],
  );
};

interface ColumnIdentity {
  id?: string;
  meta?: { label?: string; cell?: CellOpts };
}
export const deletionTargets = (columns: readonly ColumnIdentity[], ids: string[]) => {
  const wanted = new Set(ids);
  const matched = columns.filter(
    (column) => column.id && isUserColumn(column.id) && wanted.has(column.id),
  );
  if (!wanted.size || matched.length !== wanted.size) {
    return null;
  }
  return { ids: wanted, labels: matched.map((column) => column.meta?.label ?? column.id) };
};

interface Controls<T extends DataGridRowData> {
  readColumns: () => readonly ColumnIdentity[];
  readData: () => T[];
  setData: (next: (previous: T[]) => T[]) => void;
  removeColumns: (ids: Set<string>) => void;
  table: DataGridTable<T>;
  meta: TableMeta<DataGridFeatures, T>;
  search: SearchState | undefined;
  scroll: (position: CellPosition) => Promise<void>;
  append: (count: number) => T[];
  setTheme: (theme: string) => void;
  navigate: (route: string) => void;
}

const review = (title: string, label: string, apply: () => void) => {
  toast(title, {
    duration: Infinity,
    action: { label, onClick: apply },
    cancel: {
      label: "Cancel",
      onClick: () => {
        // Sonner dismisses the review.
      },
    },
  });
};

const clipboard = (action: "copy" | "cut" | "paste", execute: () => void) => {
  const label = { copy: "Copy", cut: "Cut", paste: "Paste" }[action];
  review(
    action === "paste"
      ? "Paste your clipboard into this selection?"
      : `${label} the selection to your clipboard?`,
    label,
    execute,
  );
};

const position = (address: { row: number; columnId: string }) => ({
  rowIndex: address.row - 1,
  columnId: address.columnId,
});
const stale = "The target changed while the assistant was working. Select it again to retry.";

const columnCommand = <T extends DataGridRowData>(
  table: DataGridTable<T>,
  command: Extract<WorkspaceAction, { columnId: string }>,
) => {
  const column = table
    .getAllLeafColumns()
    .find((c) => c.id === command.columnId && isUserColumn(c.id));
  if (!column) {
    toast.error("Column unavailable");
    return;
  }
  switch (command.action) {
    case "visibility": {
      if (column.getCanHide()) {
        column.toggleVisibility(command.visible);
      }
      break;
    }
    case "pin": {
      if (column.getCanPin()) {
        column.pin(command.side === "none" ? false : command.side);
      }
      break;
    }
    case "resize": {
      if (!column.getCanResize()) {
        return;
      }
      const { width } = command;
      if (width === null) {
        column.resetSize();
      } else {
        table.setColumnSizing((previous) => ({ ...previous, [column.id]: width }));
      }
      break;
    }
    case "move_column": {
      const order = table
        .getAllLeafColumns()
        .map((c) => c.id)
        .filter((id) => id !== column.id);
      const index =
        command.afterColumnId === null
          ? order.findIndex(isUserColumn)
          : order.indexOf(command.afterColumnId) + 1;
      if (index < 0 || (command.afterColumnId !== null && index === 0)) {
        return;
      }
      order.splice(index, 0, column.id);
      table.setColumnOrder(order);
      break;
    }
    default: {
      break;
    }
  }
};

const searchCommand = (search: SearchState | undefined, command: WorkspaceAction) => {
  if (!search) {
    return;
  }
  switch (command.action) {
    case "search": {
      search.onSearchOpenChange(true);
      search.onSearchQueryChange(command.query);
      search.onSearch(command.query);
      break;
    }
    case "next_match": {
      search.onNavigateToNextMatch();
      break;
    }
    case "previous_match": {
      search.onNavigateToPrevMatch();
      break;
    }
    case "close_search": {
      search.onSearchOpenChange(false);
      break;
    }
    default: {
      break;
    }
  }
};

// Matching on object identity also detects immutable edits to a row. Rebuild
// this index only once per command so full-column operations stay linear.
export const locateCells = <T extends DataGridRowData>(
  original: readonly { original: T }[],
  current: readonly { original: T }[],
  visible: readonly string[],
) => {
  const index = new Map(current.map((row, i) => [row.original, i]));
  const allowed = new Set(visible);
  return (cell: CellPosition) => {
    const row = original[cell.rowIndex];
    if (!row || !allowed.has(cell.columnId)) {
      return;
    }
    const rowIndex = index.get(row.original);
    return rowIndex === undefined ? undefined : { rowIndex, columnId: cell.columnId };
  };
};

// Validate the complete batch before committing. Advance only this turn's own
// record identities, so a later command can revisit them but a manual edit
// to the same record still rejects a delayed command.
export const prepareWrites = <T extends DataGridRowData>(
  rows: readonly { original: T }[],
  data: T[],
  columns: readonly ColumnIdentity[],
  updates: CellUpdate[],
) => {
  if (!updates.length) {
    return { error: "No matching cells in the submitted selection." };
  }
  const byId = new Map(columns.map((column) => [column.id, column]));
  const current = new Set(data);
  const revisions = new Map<number, T>();
  for (const update of updates) {
    const row = rows[update.rowIndex];
    const column = byId.get(update.columnId);
    if (!row || !current.has(row.original) || !column || !isUserColumn(update.columnId)) {
      return { error: stale };
    }
    const value = normalizeWrite(update.value, column.meta?.cell);
    if (value === undefined) {
      return { error: `Invalid value for ${update.columnId}. No cells changed.` };
    }
    const base = revisions.get(update.rowIndex) ?? row.original;
    revisions.set(update.rowIndex, { ...base, [update.columnId]: value });
  }
  const replacements = new Map<T, T>();
  for (const [index, updated] of revisions) {
    const row = rows[index];
    if (row) {
      replacements.set(row.original, updated);
    }
  }
  return {
    error: null,
    revisions,
    apply: (previous: T[]) => previous.map((row) => replacements.get(row) ?? row),
  };
};

// Keep original row objects local. Never redirect a delayed write to the new
// occupant of an index after the user deletes, edits or filters a row.
export const captureGridTurn = <T extends DataGridRowData>(getControls: () => Controls<T>) => {
  const { table, readColumns } = getControls();
  const initialColumns = readColumns();
  const deleteColumns = (ids: string[]) => {
    const targets = deletionTargets(initialColumns, ids);
    if (!targets || initialColumns !== readColumns()) {
      toast.error("The requested columns are protected or have changed.");
      return;
    }
    review(`Delete ${targets.labels.join(", ")}?`, "Delete", () => {
      const current = getControls();
      if (initialColumns !== current.readColumns()) {
        toast.error(stale);
        return;
      }
      current.removeColumns(targets.ids);
    });
  };
  const rows = table
    .getRowModel()
    .rows.map((row) => ({ index: row.index, original: row.original }));
  const getVisibleIds = () =>
    getControls()
      .table.getVisibleLeafColumns()
      .flatMap((c) => (isUserColumn(c.id) ? [c.id] : []));
  const columns = getVisibleIds();
  const keys = captureKeys(table);
  const state = useDataGridStore.getState();
  const selection = new Set(
    [...keys]
      .map(parseCellKey)
      .map((cell) => getCellKey(rows[cell.rowIndex]?.index ?? -1, cell.columnId)),
  );
  let target = keys;
  const modelIndex = new Map(rows.map((row, index) => [row.index, index]));

  const resolver = () => {
    const current = getControls().table;
    const visible = getVisibleIds();
    return locateCells(rows, current.getRowModel().rows, visible);
  };
  const resolveTarget = () => {
    const locate = resolver();
    const cells = [...target].map((key) => locate(parseCellKey(key)));
    const valid = cells.filter((cell) => cell !== undefined);
    if (!valid.length || valid.length !== cells.length) {
      toast.error(stale);
      return [];
    }
    return valid;
  };
  const select = () => {
    const cells = resolveTarget();
    const [first] = cells;
    if (!first) {
      return;
    }
    useDataGridStore.getState().batch({
      focusedCell: first,
      editingCell: null,
      rowSelection: {},
      selectionState: {
        isSelecting: false,
        selectedCells: new Set(cells.map((cell) => getCellKey(cell.rowIndex, cell.columnId))),
        selectionRange: null,
      },
    });
    return first;
  };
  const write = (updates: CellUpdate[]) => {
    const current = getControls();
    const result = prepareWrites(rows, current.readData(), current.readColumns(), updates);
    if (result.error !== null) {
      toast.error(result.error);
      return;
    }
    current.setData(result.apply);
    for (const [rowIndex, original] of result.revisions) {
      const row = rows[rowIndex];
      if (row) {
        row.original = original;
      }
    }
    toast.success(`Updated ${updates.length} ${updates.length === 1 ? "cell" : "cells"}`);
  };
  const enrich = (updates: CellUpdate[]) =>
    write(
      updates.flatMap((update) => {
        const visible = modelIndex.get(update.rowIndex);
        return visible !== undefined && selection.has(getCellKey(update.rowIndex, update.columnId))
          ? [{ ...update, rowIndex: visible }]
          : [];
      }),
    );
  const actOnTarget = (command: WorkspaceAction) => {
    const { meta, scroll } = getControls();
    switch (command.action) {
      case "copy":
      case "cut":
      case "paste": {
        const { action } = command;
        const captured = target;
        clipboard(action, () => {
          if (captured !== target) {
            toast.error(stale);
            return;
          }
          if (!select()) {
            return;
          }
          const handlers = {
            copy: meta.onCellsCopy,
            cut: meta.onCellsCut,
            paste: meta.onCellsPaste,
          };
          handlers[action]?.();
        });
        break;
      }
      case "delete_selected_rows": {
        const count = new Set([...target].map((key) => parseCellKey(key).rowIndex)).size;
        if (!count) {
          toast.error("Select rows to delete first.");
          return;
        }
        const captured = target;
        review(`Delete ${count} selected rows?`, "Delete", () => {
          if (captured !== target) {
            toast.error(stale);
            return;
          }
          const indices = new Set(resolveTarget().map((cell) => cell.rowIndex));
          if (indices.size) {
            void meta.onRowsDelete?.([...indices]);
          }
        });
        break;
      }
      case "clear_cells": {
        write([...target].map((key) => ({ ...parseCellKey(key), value: null })));
        break;
      }
      case "deselect": {
        target = new Set();
        meta.onSelectionClear?.();
        useDataGridStore.getState().setFocusedCell(null);
        break;
      }
      case "edit_cell": {
        const cell = resolver()(position(command.cell));
        if (!cell) {
          toast.error(stale);
          return;
        }
        void scroll(cell).then(() => meta.onCellEditingStart?.(cell.rowIndex, cell.columnId));
        break;
      }
      default: {
        break;
      }
    }
  };
  const selectCommand = (action: WorkspaceAction) => {
    if (action.action === "select") {
      const start = position(action.start);
      const end = position(action.end ?? action.start);
      if (!rows[start.rowIndex] || !rows[end.rowIndex]) {
        toast.error("Range outside the table");
        return;
      }
      target = rangeCells(getVisibleIds(), start, end);
    } else {
      const selected =
        action.action === "select_rows" ? action.rows : rows.map((_, index) => index + 1);
      target = new Set(selected.flatMap((row) => columns.map((id) => getCellKey(row - 1, id))));
    }
    const first = select();
    if (first) {
      const current = getControls();
      if (action.action !== "select") {
        current.table.setRowSelection(
          Object.fromEntries(
            resolveTarget().map((cell) => [
              current.table.getRowModel().rows[cell.rowIndex]?.id,
              true,
            ]),
          ),
        );
      }
      void current.scroll(first);
    }
  };
  const run = (command: WorkspaceAction) => {
    const current = getControls();
    if ("columnId" in command) {
      columnCommand(current.table, command);
      return;
    }
    switch (command.action) {
      case "search":
      case "next_match":
      case "previous_match":
      case "close_search": {
        searchCommand(current.search, command);
        break;
      }
      case "theme": {
        current.setTheme(command.theme);
        break;
      }
      case "open_table": {
        review("Switch tables? In-memory changes to this table will be lost.", "Switch", () =>
          current.navigate(command.route),
        );
        break;
      }
      case "write": {
        write(command.cells.map((cell) => ({ ...position(cell), value: cell.value })));
        break;
      }
      case "select":
      case "select_rows":
      case "select_all": {
        selectCommand(command);
        break;
      }
      case "append": {
        const start = current.readData().length;
        const added = current.append(command.count);
        for (const [offset, original] of added.entries()) {
          rows.push({ index: start + offset, original });
        }
        break;
      }
      case "height": {
        current.meta.onRowHeightChange?.(command.value);
        break;
      }
      default: {
        actOnTarget(command);
      }
    }
  };
  return {
    run,
    deleteColumns,
    enrich,
    keys,
    context: {
      visibleRowCount: rows.length,
      visibleColumns: columns,
      rowHeight: state.rowHeight,
      search: state.searchQuery,
      selectedRows: [...new Set([...keys].map((key) => parseCellKey(key).rowIndex + 1))],
      columnLayout: table
        .getAllLeafColumns()
        .filter((c) => isUserColumn(c.id))
        .map((c) => ({
          id: c.id,
          visible: c.getIsVisible(),
          width: c.getSize(),
          pin: c.getIsPinned() || "none",
        })),
    },
  };
};
