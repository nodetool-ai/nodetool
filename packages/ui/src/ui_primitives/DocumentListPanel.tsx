// The shell every sidebar document list shares: filter box, loading/error/empty
// states, date-grouped rows, delete confirmation. Rows come from `renderItem`.

import { useTranslation } from "react-i18next";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

import { groupByDate } from "../utils/groupByDate.js";
import { SearchInput } from "./SearchInput.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import { EmptyState } from "./EmptyState.js";
import { FlexColumn } from "./FlexColumn.js";
import { LoadingSpinner } from "./LoadingSpinner.js";

export interface DocumentListPanelDocument {
  id: string;
  name: string;
  updatedAt: string;
}

export interface DocumentListPanelProps<T extends DocumentListPanelDocument> {
  /** Lowercase singular noun, e.g. "sketch". Titles the delete dialog. */
  singular: string;
  /** Lowercase plural noun, e.g. "sketches". Fills search, loading, error and empty copy. */
  plural: string;
  documents: readonly T[] | undefined;
  isLoading: boolean;
  isError: boolean;
  errorMessage?: string;
  /** Optional action shown alongside an error, such as bug reporting. */
  errorAction?: ReactNode;
  /** Shown under "No <plural> yet" when the user has not created any. */
  emptyDescription: string;
  /** The document awaiting delete confirmation; `null` keeps the dialog closed. */
  deleteTarget: { name: string } | null;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
  renderItem: (document: T) => ReactNode;
  /** Extra match for the search box, e.g. a description. The name always matches. */
  matches?: (document: T, needle: string) => boolean;
  /**
   * Optional single heading for all dated rows (e.g. "Your skills") instead of
   * grouping them by date ("Today", "Yesterday", …).
   */
  datedGroupLabel?: string;
  /**
   * Heading for rows whose `updatedAt` is not a date, such as shipped skills
   * that have no row. They sort after every dated row.
   */
  undatedGroupLabel?: string;
  /** Focus the search box when the panel opens. Defaults to false so drawers do not draw a focus ring on open. */
  autoFocusSearch?: boolean;
  /** Whether the host permits focusing a search field on open. */
  autoFocusEnabled?: boolean;
}

export function DocumentListPanel<T extends DocumentListPanelDocument>({
  singular,
  plural,
  documents,
  isLoading,
  isError,
  errorMessage,
  errorAction,
  emptyDescription,
  deleteTarget,
  onCancelDelete,
  onConfirmDelete,
  renderItem,
  matches,
  datedGroupLabel,
  undatedGroupLabel,
  autoFocusEnabled = true,
  autoFocusSearch = false
}: DocumentListPanelProps<T>) {
  const { t } = useTranslation();
  const [filterValue, setFilterValue] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (autoFocusSearch && autoFocusEnabled) {
      searchRef.current?.focus();
    }
  }, [autoFocusSearch, autoFocusEnabled]);

  const rows = useMemo(() => {
    const all = documents ?? [];
    const needle = filterValue.trim().toLowerCase();
    const filtered = needle
      ? all.filter(
          (item) =>
            item.name.toLowerCase().includes(needle) ||
            (matches?.(item, needle) ?? false)
        )
      : all;
    // Parsed once per row instead of twice per comparison — this whole pass
    // re-runs on every keystroke in the filter box. An unparseable date becomes
    // -Infinity, so undated rows sort last instead of the comparator returning NaN.
    const sorted = filtered
      .map((item) => {
        const updatedAt = Date.parse(item.updatedAt);
        return {
          item,
          updatedAt: Number.isNaN(updatedAt) ? -Infinity : updatedAt
        };
      })
      .sort((a, b) =>
        a.updatedAt === b.updatedAt ? 0 : b.updatedAt - a.updatedAt
      );

    // One `now` for the whole pass; `groupByDate` otherwise builds a fresh
    // Date per row.
    const now = new Date();
    let currentGroup = "";
    // Without a label, undated rows follow the last dated group unheaded.
    const undated = undatedGroupLabel ?? "";
    return sorted.map(({ item, updatedAt }) => {
      const group =
        updatedAt === -Infinity
          ? undated
          : (datedGroupLabel ?? groupByDate(item.updatedAt, now));
      const showHeader = group !== "" && group !== currentGroup;
      currentGroup = group;
      return { item, group, showHeader };
    });
  }, [documents, filterValue, matches, datedGroupLabel, undatedGroupLabel]);

  return (
    <FlexColumn fullHeight fullWidth gap={0} className="nt-document-list-panel">
      <ConfirmDialog
        open={deleteTarget !== null}
        onClose={onCancelDelete}
        onConfirm={onConfirmDelete}
        title={t("i18n-next87.documentListPanel.deleteTitle", { singular })}
        content={t("i18n-next87.documentListPanel.deleteConfirmation", {
          name: deleteTarget?.name ?? ""
        })}
        confirmText={t("i18n-next87.documentListPanel.delete")}
        cancelText={t("i18n-next87.documentListPanel.cancel")}
      />
      <div className="list-panel-search">
        <SearchInput
          className="qa-search"
          onClear={() => setFilterValue("")}
          ariaLabel={t("screen_nodes.filterCategory")}
          clearTooltip={t("screen_nodes.clearFilter")}
          fullWidth
          ref={searchRef}
          value={filterValue}
          onChange={setFilterValue}
          placeholder={t("i18n-next87.documentListPanel.search", { plural })}
        />
      </div>

      {isLoading ? (
        <FlexColumn
          gap={2}
          justify="center"
          align="center"
          className="nt-document-list-panel__state"
        >
          <LoadingSpinner
            size="large"
            text={t("i18n-next87.documentListPanel.loading", { plural })}
          />
        </FlexColumn>
      ) : isError ? (
        <FlexColumn
          gap={2}
          justify="center"
          align="center"
          className="nt-document-list-panel__state nt-document-list-panel__state--padded"
        >
          <EmptyState
            variant="error"
            title={t("i18n-next87.documentListPanel.loadError", { plural })}
            description={
              errorMessage ?? t("i18n-next87.documentListPanel.tryAgainLater")
            }
          />
          {errorAction}
        </FlexColumn>
      ) : rows.length === 0 ? (
        <FlexColumn
          gap={2}
          justify="center"
          align="center"
          className="nt-document-list-panel__state nt-document-list-panel__state--padded"
        >
          <EmptyState
            title={
              filterValue
                ? t("i18n-next87.documentListPanel.noMatching", { plural })
                : t("i18n-next87.documentListPanel.noneYet", { plural })
            }
            description={
              filterValue
                ? t("i18n-next87.documentListPanel.tryDifferentSearch")
                : emptyDescription
            }
          />
        </FlexColumn>
      ) : (
        <FlexColumn className="list-panel-list" gap={0.5}>
          {rows.map(({ item, group, showHeader }) => (
            <Fragment key={item.id}>
              {showHeader && (
                <div className="date-header-row">
                  <span className="date-header">{group}</span>
                </div>
              )}
              {renderItem(item)}
            </Fragment>
          ))}
        </FlexColumn>
      )}
    </FlexColumn>
  );
}
