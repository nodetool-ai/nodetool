/**
 * The numbered list of a clip's range edits, each with its status.
 */

import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import type { ClipEdit, ClipEditStatus } from "@nodetool-ai/protocol";

import {
  Caption,
  FlexColumn,
  FlexRow,
  SelectableListItem,
  StatusPill,
  Text,
  SPACING,
  type StatusPillTone
} from "../../ui_primitives";
import { formatSeconds } from "./clipEditView";

const TONES: Record<ClipEditStatus, StatusPillTone> = {
  open: "neutral",
  rendering: "rendering",
  ready: "warning",
  kept: "done",
  failed: "failed"
};

export interface ClipEditListProps {
  edits: readonly ClipEdit[];
  selectedId: string | null;
  onSelect: (editId: string) => void;
}

const ClipEditListInner: React.FC<ClipEditListProps> = ({
  edits,
  selectedId,
  onSelect
}) => {
  const { t, i18n } = useTranslation();
  if (edits.length === 0) {
    return (
      <Caption color="secondary">{t("storyboardClipEdit.noEdits")}</Caption>
    );
  }
  return (
    <FlexColumn
      component="ol"
      gap={SPACING.xs}
      aria-label={t("storyboardClipEdit.edits")}
      sx={{ listStyle: "none", m: 0, p: 0 }}
    >
      {edits.map((edit, index) => (
        <li key={edit.id}>
          <SelectableListItem
            selected={edit.id === selectedId}
            aria-current={edit.id === selectedId}
            onClick={() => onSelect(edit.id)}
            // The selected background marks the row on its own.
            sx={{ borderLeftColor: "transparent" }}
          >
            <FlexRow
              align="center"
              gap={SPACING.sm}
              sx={{ width: "100%", minWidth: 0 }}
            >
              <Text size="small">{index + 1}.</Text>
              <FlexColumn sx={{ flex: 1, minWidth: 0 }}>
                <Text size="small" truncate>
                  {edit.comment ||
                    edit.marks.find((mark) => mark.text)?.text ||
                    t("storyboardClipEdit.marksOnly")}
                </Text>
                <Caption color="secondary">
                  {t("storyboardClipEdit.rangeLabel", {
                    start: t("storyboardClipEdit.seconds", {
                      value: formatSeconds(edit.start_seconds, i18n.language)
                    }),
                    end: t("storyboardClipEdit.seconds", {
                      value: formatSeconds(edit.end_seconds, i18n.language)
                    })
                  })}
                </Caption>
              </FlexColumn>
              <StatusPill tone={TONES[edit.status]}>
                {t(`storyboardClipEdit.status.${edit.status}`)}
              </StatusPill>
            </FlexRow>
          </SelectableListItem>
        </li>
      ))}
    </FlexColumn>
  );
};

export const ClipEditList = memo(ClipEditListInner);
