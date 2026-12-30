/**
 * DocumentBar
 *
 * The first row of every document surface, under the workspace app bar. It
 * has fixed slots, filled in the same order by every document type:
 *
 * | Slot     | Content                                              |
 * |----------|------------------------------------------------------|
 * | Identity | Title (renames inline), then `SaveStatus`            |
 *
 * A host that already shows the name, such as a workspace tab, passes
 * `showTitle={false}`: the Identity slot keeps only the status and the
 * name stays in the bar's accessible label.
 * | History  | Undo, Redo                                           |
 * | Mode     | One `ModeSwitch`                                     |
 * | View     | Layout menu, panel toggles                           |
 * | Actions  | One primary button, then secondary buttons, then ⋮   |
 *
 * A slot the type does not fill renders nothing and takes no width. The
 * surface renders the bar itself, so it sits inside the tab's `inert`
 * boundary when the tab is in the background. Editing tools stay in rows
 * inside the surface. See docs/workspace-document-bar-design.md.
 */

import React, { memo, useState } from "react";
import { useTranslation } from "react-i18next";

import { joinClassNames } from "./Box.js";
import { InlineEditableText } from "./InlineEditableText.js";
import { Toolbar, ToolbarDivider, ToolbarGroup } from "./Toolbar.js";

/** Bar height, px: the `normal` toolbar density. */
export const DOCUMENT_BAR_HEIGHT = 40;

export interface DocumentBarProps {
  /** The document name. */
  title: string;
  /**
   * Whether the bar draws the title. Off where the host already shows the
   * name, such as the workspace tab of the document. Defaults to true.
   */
  showTitle?: boolean;
  /** Renames the document. Omit for a name that cannot change. */
  onRename?: (name: string) => void;
  /** Usually a `SaveStatus`. */
  status?: React.ReactNode;
  /** Undo and Redo. */
  history?: React.ReactNode;
  /** One `ModeSwitch`. */
  mode?: React.ReactNode;
  /** Layout menu and panel toggles. */
  view?: React.ReactNode;
  /** At most one filled button, then secondary buttons, then the ⋮ menu. */
  actions?: React.ReactNode;
  className?: string;
}

/** The slots a surface fills. The title and rename come from the host. */
export type DocumentBarSlots = Pick<
  DocumentBarProps,
  "status" | "history" | "mode" | "view" | "actions"
>;

/**
 * Draws the bar from an editor's slots. An editor that sits inside a host
 * (a workspace tab, a dialog) takes one, so the host decides the title and
 * the rename while the editor supplies its status, history and actions.
 */
export type DocumentBarRender = (slots: DocumentBarSlots) => React.ReactNode;

const DocumentBarInternal: React.FC<DocumentBarProps> = ({
  title,
  showTitle = true,
  onRename,
  status,
  history,
  mode,
  view,
  actions,
  className
}) => {
  const { t } = useTranslation();
  const [renaming, setRenaming] = useState(false);
  const tools = [history, mode, view].filter(Boolean);
  const hasIdentity = showTitle || Boolean(status);

  return (
    <Toolbar
      className={joinClassNames("nt-document-bar document-bar", className)}
      role="toolbar"
      aria-label={t("i18n-next103.documentBar.label", { title })}
    >
      {hasIdentity && (
        <div
          className={joinClassNames(
            "nt-document-bar__identity document-bar-identity",
            showTitle && "document-bar-identity--titled"
          )}
        >
          {showTitle && (
            <InlineEditableText
              value={title}
              editing={renaming}
              onEditingChange={(next) => setRenaming(next && Boolean(onRename))}
              onCommit={(next) => onRename?.(next)}
              ariaLabel={t("i18n-next103.documentBar.rename")}
              title={
                onRename ? t("i18n-next103.documentBar.renameHint") : undefined
              }
              displayClassName="nt-document-bar__title document-bar-title"
              className="nt-document-bar__title-input"
            />
          )}
          {status && <div className="document-bar-status">{status}</div>}
        </div>
      )}
      {tools.map((slot, index) => (
        <React.Fragment key={index}>
          {(hasIdentity || index > 0) && (
            <ToolbarDivider className="document-bar-divider" />
          )}
          <ToolbarGroup className="nt-document-bar__group">{slot}</ToolbarGroup>
        </React.Fragment>
      ))}
      {actions && (
        <ToolbarGroup className="nt-document-bar__actions document-bar-actions">
          {actions}
        </ToolbarGroup>
      )}
    </Toolbar>
  );
};

export const DocumentBar = memo(DocumentBarInternal);
DocumentBar.displayName = "DocumentBar";
