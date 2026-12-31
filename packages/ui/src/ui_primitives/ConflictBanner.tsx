/**
 * ConflictBanner Component
 *
 * The one document-level notice that lists every conflict a merge produced
 * and lets the user accept or discard each external value (see ADR 0001).
 * Mounted by each document editor shell.
 *
 * A conflict may carry `detail` — the refused external value as text (e.g. a
 * script's code). The banner hides it behind a toggle so the list stays
 * scannable.
 */

import { forwardRef, useState, type CSSProperties, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { AlertBanner } from "./AlertBanner.js";
import { Caption } from "./Caption.js";
import { EditorButton } from "../editor_ui/EditorButton.js";
import { joinClassNames } from "./Box.js";

export interface ConflictBannerConflict {
  /** Stable id of the merge unit, used as the React key and in callbacks. */
  unitId: string;
  /** One-line description of the refused external value. */
  label: string;
  /** The refused value as text, when it is worth reading in full. */
  detail?: string;
  /** The draft value as text, shown beside `detail` for a two-pane view. */
  draftDetail?: string;
}

export interface ConflictBannerProps {
  conflicts: ConflictBannerConflict[];
  onAccept: (unitId: string) => void;
  onDiscard: (unitId: string) => void;
  /** Label for the accept action. Defaults to "Accept". */
  acceptLabel?: string;
  /** Label for the discard action. Defaults to "Discard". */
  discardLabel?: string;
  className?: string;
  style?: CSSProperties;
}

function ConflictRow({
  conflict,
  onAccept,
  onDiscard,
  acceptLabel,
  discardLabel
}: {
  conflict: ConflictBannerConflict;
  onAccept: (unitId: string) => void;
  onDiscard: (unitId: string) => void;
  acceptLabel: string;
  discardLabel: string;
}): ReactElement {
  const { t } = useTranslation();
  const [showDetail, setShowDetail] = useState(false);
  const hasDraft = conflict.draftDetail != null;
  const hasDetail = conflict.detail != null;
  const toggleLabel = hasDraft
    ? showDetail
      ? t("i18n-next88.conflictBanner.hideDiff")
      : t("i18n-next88.conflictBanner.viewDiff")
    : showDetail
      ? t("i18n-next88.conflictBanner.hideExternalValue")
      : t("i18n-next88.conflictBanner.viewExternalValue");
  return (
    <div className="nt-conflict-banner__row">
      <div className="nt-conflict-banner__row-header">
        <Caption noWrap>{conflict.label}</Caption>
        <div className="nt-conflict-banner__actions">
          {hasDetail && (
            <EditorButton
              size="small"
              onClick={() => setShowDetail((value) => !value)}
            >
              {toggleLabel}
            </EditorButton>
          )}
          <EditorButton size="small" onClick={() => onAccept(conflict.unitId)}>
            {acceptLabel}
          </EditorButton>
          <EditorButton size="small" onClick={() => onDiscard(conflict.unitId)}>
            {discardLabel}
          </EditorButton>
        </div>
      </div>
      {showDetail && hasDetail && (
        <div className="nt-conflict-banner__panes">
          {hasDraft && (
            <div className="nt-conflict-banner__pane nt-conflict-banner__pane--flex">
              <Caption>{t("i18n-next88.conflictBanner.yourEdit")}</Caption>
              <pre className="nt-conflict-banner__code">{conflict.draftDetail}</pre>
            </div>
          )}
          <div
            className={joinClassNames(
              "nt-conflict-banner__pane",
              hasDraft && "nt-conflict-banner__pane--flex"
            )}
          >
            {hasDraft && (
              <Caption>{t("i18n-next88.conflictBanner.external")}</Caption>
            )}
            <pre className="nt-conflict-banner__code">{conflict.detail}</pre>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * ConflictBanner - lists the external values a dirty draft refused.
 */
export const ConflictBanner = forwardRef<HTMLDivElement, ConflictBannerProps>(
  (
    { conflicts, onAccept, onDiscard, acceptLabel, discardLabel, className, style },
    ref
  ) => {
    const { t } = useTranslation();
    const resolvedAcceptLabel = acceptLabel ?? t("i18n-next88.conflictBanner.accept");
    const resolvedDiscardLabel = discardLabel ?? t("i18n-next88.conflictBanner.discard");
    const summary = t("i18n-next88.conflictBanner.summary", { count: conflicts.length });

    return (
      <AlertBanner
        ref={ref}
        severity="warning"
        title={summary}
        className={className}
        style={style}
      >
        <div className="nt-conflict-banner__list">
          {conflicts.map((conflict) => (
            <ConflictRow
              key={conflict.unitId}
              conflict={conflict}
              onAccept={onAccept}
              onDiscard={onDiscard}
              acceptLabel={resolvedAcceptLabel}
              discardLabel={resolvedDiscardLabel}
            />
          ))}
        </div>
      </AlertBanner>
    );
  }
);

ConflictBanner.displayName = "ConflictBanner";
