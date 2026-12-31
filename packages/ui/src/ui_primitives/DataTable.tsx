/**
 * DataTable Component
 *
 * A semantic tabular data component rendered as HTML
 * (`<table>`, `<thead>`, `<tbody>`, `<tr>`, `<th>`, `<td>`) styled via
 * `@layer nt.components`.
 */

import React, { memo, useCallback, type CSSProperties } from "react";
import { joinClassNames } from "./Box.js";

export type DataTableAlign = "inherit" | "left" | "center" | "right" | "justify";

export interface DataTableProps
  extends React.TableHTMLAttributes<HTMLTableElement> {
  /** Column definitions */
  columns: DataTableColumn[];
  /** Row data */
  rows: Record<string, React.ReactNode>[];
  /** Compact size */
  compact?: boolean;
  /** Sticky header */
  stickyHeader?: boolean;
  /** Max height for scrollable table */
  maxHeight?: number | string;
  /** Additional class name for the outer scrollable container */
  containerClassName?: string;
  /** Inline styles for the outer scrollable container */
  containerStyle?: CSSProperties;
  /** Callback when a row is clicked */
  onRowClick?: (row: Record<string, React.ReactNode>, index: number) => void;
  /** Key field for row identification */
  rowKey?: string;
  /** Whether to show borders between cells */
  bordered?: boolean;
  /** Whether to stripe alternate rows */
  striped?: boolean;
  /** Legacy compatibility prop stripped before DOM */
  padding?: "normal" | "checkbox" | "none";
}

export interface DataTableColumn {
  /** Unique key matching the row data field */
  key: string;
  /** Display header label */
  label: React.ReactNode;
  /** Column width */
  width?: number | string;
  /** Text alignment */
  align?: DataTableAlign;
  /** Custom cell renderer */
  render?: (
    value: React.ReactNode,
    row: Record<string, React.ReactNode>,
    index: number
  ) => React.ReactNode;
}

/**
 * DataTable - A themed table for tabular data display
 */
const DataTableInternal: React.FC<DataTableProps> = (allProps) => {
  const {
    columns,
    rows,
    compact = false,
    stickyHeader = false,
    maxHeight,
    containerClassName,
    containerStyle,
    onRowClick,
    rowKey,
    bordered = false,
    striped = false,
    className,
    padding: _padding,
    ...rest
  } = allProps;

  const handleRowKeyDown = useCallback(
    (
      event: React.KeyboardEvent<HTMLTableRowElement>,
      row: Record<string, React.ReactNode>,
      index: number
    ) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onRowClick?.(row, index);
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const sibling =
          event.key === "ArrowDown"
            ? event.currentTarget.nextElementSibling
            : event.currentTarget.previousElementSibling;
        if (sibling instanceof HTMLElement) {
          event.preventDefault();
          sibling.focus();
        }
      }
    },
    [onRowClick]
  );

  const mergedContainerStyle: CSSProperties | undefined =
    maxHeight !== undefined || containerStyle
      ? {
          ...(maxHeight !== undefined ? { maxHeight } : undefined),
          ...containerStyle
        }
      : undefined;

  return (
    <div
      className={joinClassNames(
        "nt-data-table-container",
        maxHeight !== undefined && "nt-data-table-container--scrollable",
        containerClassName
      )}
      style={mergedContainerStyle}
    >
      <table
        className={joinClassNames(
          "nt-data-table",
          compact && "nt-data-table--compact",
          stickyHeader && "nt-data-table--sticky-header",
          bordered && "nt-data-table--bordered",
          striped && "nt-data-table--striped",
          className
        )}
        {...rest}
      >
        <thead className="nt-data-table__head">
          <tr className="nt-data-table__row">
            {columns.map((col) => (
              <th
                key={col.key}
                scope="col"
                className={joinClassNames(
                  "nt-data-table__cell nt-data-table__head-cell",
                  col.align && col.align !== "inherit" && `nt-data-table__cell--align-${col.align}`
                )}
                style={col.width !== undefined ? { width: col.width } : undefined}
              >
                {col.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="nt-data-table__body">
          {rows.map((row, index) => (
            <tr
              key={rowKey ? String(row[rowKey]) : index}
              className={joinClassNames(
                "nt-data-table__row",
                onRowClick && "nt-data-table__row--clickable"
              )}
              onClick={onRowClick ? () => onRowClick(row, index) : undefined}
              onKeyDown={
                onRowClick ? (event) => handleRowKeyDown(event, row, index) : undefined
              }
              tabIndex={onRowClick ? 0 : undefined}
            >
              {columns.map((col) => (
                <td
                  key={col.key}
                  className={joinClassNames(
                    "nt-data-table__cell",
                    col.align && col.align !== "inherit" && `nt-data-table__cell--align-${col.align}`
                  )}
                >
                  {col.render ? col.render(row[col.key], row, index) : row[col.key]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

export const DataTable = memo(DataTableInternal);
DataTable.displayName = "DataTable";
