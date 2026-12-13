"use client";

/* oxlint-disable jsx-a11y/prefer-tag-over-role -- WAI-ARIA grid on a virtualized div layout; table elements can't be absolutely positioned per row */
import type { ColumnSort } from "@tanstack/react-table";
import { Plus } from "lucide-react";
import * as React from "react";
import { DataGridColumnHeader } from "@/components/data-grid/data-grid-column-header";
import { DataGridContextMenu } from "@/components/data-grid/data-grid-context-menu";
import { DataGridPasteDialog } from "@/components/data-grid/data-grid-paste-dialog";
import { DataGridRow } from "@/components/data-grid/data-grid-row";
import { DataGridSearch } from "@/components/data-grid/data-grid-search";
import { useAsRef } from "@/hooks/use-as-ref";
import type { useDataGrid } from "@/hooks/use-data-grid";
import { flexRender, getColumnBorderVisibility, getColumnPinningStyle } from "@/lib/data-grid";
import { cn } from "cn";
import type { DataGridRowData, Direction } from "@/lib/data-grid-types";
import { isFunction } from "@/lib/is-function";

const EMPTY_CELL_SELECTION_SET = new Set<string>();
const EMPTY_GENERATING_CELLS_SET = new Set<string>();

const getAriaSort = (currentSort: ColumnSort | undefined, isSortable: boolean) => {
  if (currentSort) {
    return currentSort.desc ? "descending" : "ascending";
  }
  return isSortable ? "none" : undefined;
};

interface DataGridProps<TData extends DataGridRowData>
  extends
    Omit<ReturnType<typeof useDataGrid<TData>>, "dir" | "onScrollToRow">,
    Omit<React.ComponentProps<"div">, "contextMenu"> {
  dir?: Direction;
  height?: number;
  stretchColumns?: boolean;
}

export const DataGrid = <TData extends DataGridRowData>({
  dataGridRef,
  headerRef,
  rowMapRef,
  footerRef,
  dir = "ltr",
  table,
  tableMeta,
  virtualTotalSize,
  virtualItems,
  measureElement,
  columns,
  columnSizeVars,
  searchState,
  searchMatchesByRow,
  activeSearchMatch,
  cellSelectionMap,
  focusedCell,
  editingCell,
  rowHeight,
  contextMenu,
  pasteDialog,
  adjustLayout = false,
  onRowAdd: onRowAddProp,
  height = 600,
  stretchColumns = false,
  className,
  hasSelection: _hasSelection,
  generatingCells,
  ...props
}: DataGridProps<TData>) => {
  const { rows } = table.getRowModel();
  const readOnly = tableMeta?.readOnly ?? false;
  const { columnVisibility } = table.state;
  const { columnPinning } = table.state;

  const onRowAddRef = useAsRef(onRowAddProp);

  const onRowAdd = React.useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      onRowAddRef.current?.(event);
    },
    [onRowAddRef],
  );

  const onDataGridContextMenu = React.useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
  }, []);

  const onFooterCellKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (!onRowAddRef.current) {
        return;
      }

      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onRowAddRef.current();
      }
    },
    [onRowAddRef],
  );

  return (
    <div
      data-slot="grid-wrapper"
      dir={dir}
      {...props}
      className={cn("relative flex w-full flex-col", className)}
    >
      {searchState && <DataGridSearch {...searchState} />}
      <DataGridContextMenu tableMeta={tableMeta} columns={columns} contextMenu={contextMenu} />
      <DataGridPasteDialog tableMeta={tableMeta} pasteDialog={pasteDialog} />
      <div
        role="grid"
        aria-label="Data grid"
        aria-rowcount={rows.length + (onRowAddProp ? 1 : 0)}
        aria-colcount={columns.length}
        data-slot="grid"
        tabIndex={0}
        ref={dataGridRef}
        className="relative grid select-none overflow-auto rounded-md border focus:outline-none"
        style={{
          ...columnSizeVars,
          maxHeight: `${height}px`,
        }}
        onContextMenu={onDataGridContextMenu}
      >
        <div
          role="rowgroup"
          data-slot="grid-header"
          ref={headerRef}
          className="sticky top-0 z-10 grid border-b bg-background"
        >
          {table.getHeaderGroups().map((headerGroup, rowIndex) => (
            <div
              key={headerGroup.id}
              role="row"
              aria-rowindex={rowIndex + 1}
              data-slot="grid-header-row"
              tabIndex={-1}
              className="flex w-full"
            >
              {headerGroup.headers.map((header, colIndex) => {
                const { sorting } = table.state;
                const currentSort = sorting.find((sort) => sort.id === header.column.id);
                const isSortable = header.column.getCanSort();

                const nextHeader = headerGroup.headers[colIndex + 1];
                const isLastColumn = colIndex === headerGroup.headers.length - 1;
                const { showEndBorder, showStartBorder } = getColumnBorderVisibility({
                  column: header.column,
                  isLastColumn,
                  nextColumn: nextHeader?.column,
                });

                let headerContent: React.ReactNode = null;
                if (header.isPlaceholder) {
                  headerContent = null;
                } else if (isFunction(header.column.columnDef.header)) {
                  headerContent = (
                    <div className="size-full px-3 py-1.5">
                      {flexRender(header.column.columnDef.header, header.getContext())}
                    </div>
                  );
                } else {
                  headerContent = <DataGridColumnHeader header={header} table={table} />;
                }

                return (
                  <div
                    key={header.id}
                    role="columnheader"
                    aria-colindex={colIndex + 1}
                    aria-sort={getAriaSort(currentSort, isSortable)}
                    data-slot="grid-header-cell"
                    tabIndex={-1}
                    className={cn("relative", {
                      "border-e": showEndBorder && header.column.id !== "select",
                      "border-s": showStartBorder && header.column.id !== "select",
                      grow: stretchColumns && header.column.id !== "select",
                    })}
                    style={{
                      ...getColumnPinningStyle({ column: header.column, dir }),
                      width: `calc(var(--header-${header.id}-size) * 1px)`,
                    }}
                  >
                    {headerContent}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        <div
          role="rowgroup"
          data-slot="grid-body"
          className="relative grid"
          style={{
            contain: adjustLayout ? "layout paint" : "strict",
            height: `${virtualTotalSize}px`,
          }}
        >
          {virtualItems.map((virtualItem) => {
            const row = rows[virtualItem.index];
            if (!row) {
              return null;
            }

            const cellSelectionKeys =
              cellSelectionMap?.get(virtualItem.index) ?? EMPTY_CELL_SELECTION_SET;

            const searchMatchColumns = searchMatchesByRow?.get(virtualItem.index) ?? null;
            const isActiveSearchRow = activeSearchMatch?.rowIndex === virtualItem.index;

            return (
              <DataGridRow
                key={row.id}
                row={row}
                tableMeta={tableMeta}
                rowMapRef={rowMapRef}
                virtualItem={virtualItem}
                measureElement={measureElement}
                rowHeight={rowHeight}
                columns={columns}
                columnOrder={table.state.columnOrder}
                columnVisibility={columnVisibility}
                columnPinning={columnPinning}
                focusedCell={focusedCell}
                editingCell={editingCell}
                cellSelectionKeys={cellSelectionKeys}
                searchMatchColumns={searchMatchColumns}
                activeSearchMatch={isActiveSearchRow ? activeSearchMatch : null}
                dir={dir}
                readOnly={readOnly}
                stretchColumns={stretchColumns}
                adjustLayout={adjustLayout}
                generatingCells={generatingCells ?? EMPTY_GENERATING_CELLS_SET}
              />
            );
          })}
        </div>
        {!readOnly && onRowAddProp && (
          <div
            role="rowgroup"
            data-slot="grid-footer"
            ref={footerRef}
            className="sticky bottom-0 z-10 grid border-t bg-background"
          >
            <div
              role="row"
              aria-rowindex={rows.length + 2}
              data-slot="grid-add-row"
              tabIndex={-1}
              className="flex w-full"
            >
              <div
                role="gridcell"
                tabIndex={0}
                className="relative flex h-9 grow items-center bg-muted/30 transition-colors hover:bg-muted/50 focus:bg-muted/50 focus:outline-none"
                style={{
                  minWidth: table.getTotalSize(),
                  width: table.getTotalSize(),
                }}
                onClick={onRowAdd}
                onKeyDown={onFooterCellKeyDown}
              >
                <div className="sticky start-0 flex items-center gap-2 px-3 text-muted-foreground">
                  <Plus className="size-3.5" />
                  <span className="text-sm">Add row</span>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
