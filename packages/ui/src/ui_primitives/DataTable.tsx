/**
 * DataTable Component
 *
 * A semantic tabular data component. Renders semantic HTML (`<table>`, `<thead>`,
 * `<tbody>`, `<tr>`, `<th>`, `<td>`) styled via `@layer nt.components` when no
 * `sx`, `containerSx`, or Emotion `css-*` className is passed, and delegates to
 * MUI Table otherwise.
 */

import React, { memo, useCallback } from "react";
import {
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Paper,
  type TableProps,
  type TableCellProps,
  type SxProps,
  type Theme
} from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { hasEmotionClassName, joinClassNames } from "./Box.js";

export interface DataTableProps extends Omit<TableProps, "size"> {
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
  /** Container sx */
  containerSx?: SxProps<Theme>;
  /** Callback when a row is clicked */
  onRowClick?: (row: Record<string, React.ReactNode>, index: number) => void;
  /** Key field for row identification */
  rowKey?: string;
  /** Whether to show borders between cells */
  bordered?: boolean;
  /** Whether to stripe alternate rows */
  striped?: boolean;
}

export interface DataTableColumn {
  /** Unique key matching the row data field */
  key: string;
  /** Display header label */
  label: React.ReactNode;
  /** Column width */
  width?: number | string;
  /** Text alignment */
  align?: TableCellProps["align"];
  /** Custom cell renderer */
  render?: (
    value: React.ReactNode,
    row: Record<string, React.ReactNode>,
    index: number
  ) => React.ReactNode;
}

const MuiDataTableFallback: React.FC<DataTableProps> = ({
  columns,
  rows,
  compact = false,
  stickyHeader = false,
  maxHeight,
  containerSx,
  onRowClick,
  rowKey,
  bordered = false,
  striped = false,
  sx,
  ...props
}) => {
  const theme = useTheme();

  return (
    <TableContainer
      component={Paper}
      elevation={0}
      sx={[
        {
          maxHeight,
          overflow: maxHeight ? "auto" : undefined,
          backgroundColor: "transparent"
        },
        ...(Array.isArray(containerSx) ? containerSx : containerSx ? [containerSx] : [])
      ]}
    >
      <Table
        size={compact ? "small" : "medium"}
        stickyHeader={stickyHeader}
        sx={[
          {
            ...(bordered && {
              "& .MuiTableCell-root": {
                borderRight: `1px solid ${theme.vars.palette.divider}`,
                "&:last-child": { borderRight: "none" }
              }
            })
          },
          ...(Array.isArray(sx) ? sx : sx ? [sx] : [])
        ]}
        {...props}
      >
        <TableHead>
          <TableRow>
            {columns.map((col) => (
              <TableCell
                key={col.key}
                align={col.align}
                sx={{
                  width: col.width,
                  fontWeight: 600,
                  fontSize: compact ? theme.fontSizeSmall : undefined
                }}
              >
                {col.label}
              </TableCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row, index) => (
            <TableRow
              key={rowKey ? String(row[rowKey]) : index}
              hover={Boolean(onRowClick)}
              onClick={onRowClick ? () => onRowClick(row, index) : undefined}
              sx={{
                cursor: onRowClick ? "pointer" : undefined,
                ...(striped &&
                  index % 2 === 1 && {
                    backgroundColor: theme.vars.palette.action.hover
                  })
              }}
            >
              {columns.map((col) => (
                <TableCell key={col.key} align={col.align}>
                  {col.render ? col.render(row[col.key], row, index) : row[col.key]}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
};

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
    containerSx,
    onRowClick,
    rowKey,
    bordered = false,
    striped = false,
    sx,
    className,
    classes,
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

  if (
    sx !== undefined ||
    containerSx !== undefined ||
    classes !== undefined ||
    hasEmotionClassName(className)
  ) {
    return <MuiDataTableFallback {...allProps} />;
  }

  return (
    <div
      className={joinClassNames(
        "nt-data-table-container",
        maxHeight !== undefined && "nt-data-table-container--scrollable"
      )}
      style={maxHeight !== undefined ? { maxHeight } : undefined}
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
