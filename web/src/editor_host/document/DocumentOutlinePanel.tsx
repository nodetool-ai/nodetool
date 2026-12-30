/**
 * The heading tree of a document: one row per Markdown heading, indented by
 * level. A click jumps the page to that heading without animation. In
 * Snapshots Mode a switch picks the live document's tree or the selected
 * snapshot's, since headings can differ between versions.
 */
import { memo, useMemo, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { AccountTreeOutlinedIcon } from "@nodetool-ai/ui/icons";

import { EmptyState, FlexColumn, FlexRow, ModeSwitch, SPACING, ScrollArea, TreeRow, TruncatedText } from "../../components/ui_primitives";
import type { DocumentOutline } from "@nodetool-ai/document-editor/lexical";
import "./DocumentOutlinePanel.css";

export type DocumentOutlineSource = "current" | "snapshot";

/** Deeper levels share the last indent so long titles keep their width. */
const MAX_DEPTH = 4;

interface DocumentOutlinePanelProps {
  current: DocumentOutline | null;
  snapshot: DocumentOutline | null;
  /** Shows the Current/Snapshot switch. */
  snapshotsOpen: boolean;
  /** Whether a snapshot is selected in the list. */
  hasSnapshot: boolean;
  source: DocumentOutlineSource;
  onSourceChange: (source: DocumentOutlineSource) => void;
  /** Jumps to a heading of the live document. */
  onRevealCurrent: (key: string) => void;
}

const DocumentOutlinePanel = ({
  current,
  snapshot,
  snapshotsOpen,
  hasSnapshot,
  source,
  onSourceChange,
  onRevealCurrent
}: DocumentOutlinePanelProps) => {
  const { t } = useTranslation();
  const showingSnapshot = snapshotsOpen && source === "snapshot";
  const outline = showingSnapshot ? snapshot : current;
  const items = outline?.items ?? [];
  const minLevel = items.reduce((min, item) => Math.min(min, item.level), 6);

  const sourceOptions = useMemo(
    () =>
      [
        {
          value: "current",
          label: t("documentEditor.outline.current", "Current")
        },
        {
          value: "snapshot",
          label: t("documentEditor.outline.snapshot", "Snapshot")
        }
      ] as const,
    [t]
  );

  const reveal = (key: string): void => {
    if (showingSnapshot) {
      snapshot?.reveal(key);
    } else {
      onRevealCurrent(key);
    }
  };

  const empty = (): ReactElement => {
    let description = t(
      "documentEditor.outline.emptyBody",
      "Start a line with #, ## or ### to add a heading. Headings show up here so you can jump to them."
    );
    if (showingSnapshot) {
      description = hasSnapshot
        ? t(
            "documentEditor.outline.snapshotEmptyBody",
            "This snapshot has no headings."
          )
        : t(
            "documentEditor.outline.noSnapshotBody",
            "Select a snapshot to see its structure."
          );
    }
    return (
      <EmptyState
        size="small"
        icon={<AccountTreeOutlinedIcon />}
        title={t("documentEditor.outline.emptyTitle", "No headings")}
        description={description}
      />
    );
  };

  return (
    <FlexColumn fullWidth className="nt-web-document-outline-panel-505921-sx-1">
      {snapshotsOpen && (
        <FlexRow
          align="center"
          className="nt-web-document-outline-panel-505921-sx-2"
        >
          <ModeSwitch
            ariaLabel={t("documentEditor.outline.source", "Structure of")}
            value={source}
            onChange={onSourceChange}
            options={sourceOptions}
          />
        </FlexRow>
      )}
      {items.length === 0 ? (
        <FlexColumn
          fullWidth
          className="nt-web-document-outline-panel-505921-sx-3"
        >
          {empty()}
        </FlexColumn>
      ) : (
        <ScrollArea thin className="nt-web-document-outline-panel-505921-sx-4">
          <nav
            aria-label={
              showingSnapshot
                ? t(
                    "documentEditor.outline.snapshotLabel",
                    "Snapshot structure"
                  )
                : t("documentEditor.outline.label", "Document structure")
            }
          >
            <FlexColumn
              component="ul"
              gap={SPACING.none}
              className="nt-web-document-outline-panel-505921-sx-5"
            >
              {items.map((item) => {
                const depth = Math.min(item.level - minLevel, MAX_DEPTH);
                const active = item.key === outline?.activeKey;
                return (
                  <li key={item.key}>
                    <TreeRow
                      component="button"
                      type="button"
                      interactive
                      selected={active}
                      depth={depth}
                      aria-current={active ? "location" : undefined}
                      onClick={() => reveal(item.key)}
                      data-root-level={item.level === minLevel ? "true" : undefined}
                      className="nt-web-document-outline-panel-505921-sx-6"
                    >
                      <TruncatedText
                        component="span"
                        showTooltip
                        tooltipPlacement="left"
                        className="nt-web-document-outline-panel-505921-sx-7"
                      >
                        {item.text}
                      </TruncatedText>
                    </TreeRow>
                  </li>
                );
              })}
            </FlexColumn>
          </nav>
        </ScrollArea>
      )}
    </FlexColumn>
  );
};

export default memo(DocumentOutlinePanel);
