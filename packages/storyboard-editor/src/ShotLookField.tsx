import React, { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { CloseOutlinedIcon as CloseIcon } from "@nodetool-ai/ui/icons";
import {
  Caption,
  Dialog,
  EditorButton,
  FlexColumn,
  FlexRow,
  Label,
  Chip,
  SPACING
} from "@nodetool-ai/ui";
import { modelFamily } from "@nodetool-ai/presets";
import type { ShotRenderMode } from "@nodetool-ai/protocol";
import { presetText, PresetPicker } from "@nodetool-ai/editor-kit/presets";
import type { Catalog } from "@nodetool-ai/presets";
import { presetModeForRender } from "./shotCameraPresets.js";
import type { ShotDraft } from "./shotDraft.js";

export interface ShotLookFieldProps {
  readonly catalog: Catalog;
  draft: ShotDraft;
  onChange: (draft: ShotDraft) => void;
  videoModelId?: string | null;
  renderMode: ShotRenderMode;
  readOnly?: boolean;
  /** The board's looks, which this shot uses until it picks its own. */
  boardLookIds?: readonly string[];
}

const ShotLookField: React.FC<ShotLookFieldProps> = ({
  catalog: presetCatalog,
  draft,
  onChange,
  videoModelId,
  renderMode,
  readOnly,
  boardLookIds = []
}) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const filter = useMemo(
    () => ({ kind: "look" as const, mode: presetModeForRender(renderMode) }),
    [renderMode]
  );
  const activeFamily = videoModelId ? modelFamily(videoModelId) : null;
  const handleChange = useCallback(
    (lookPresetIds: string[]) => onChange({ ...draft, lookPresetIds }),
    [draft, onChange]
  );
  return (
    <FlexColumn gap={SPACING.xs}>
      <Label>{t("look_preset_field.title")}</Label>
      {draft.lookPresetIds.length > 0 ? null : boardLookIds.length > 0 ? (
        <Caption>
          {t("look_preset_field.inherited", {
            names: boardLookIds
              .map((id) => {
                const preset = presetCatalog.getPreset(id);
                return preset ? presetText(t, preset).name : id;
              })
              .join(", ")
          })}
        </Caption>
      ) : (
        <Caption>{t("look_preset_field.inherit")}</Caption>
      )}
      <FlexRow wrap align="center" gap={SPACING.xs}>
        {draft.lookPresetIds.map((id) => {
          const preset = presetCatalog.getPreset(id);
          const name = preset ? presetText(t, preset).name : id;
          return (
            <Chip
              key={id}
              compact
              active
              label={name}
              onDelete={
                readOnly
                  ? undefined
                  : () =>
                      handleChange(
                        draft.lookPresetIds.filter((item) => item !== id)
                      )
              }
              deleteIcon={
                <CloseIcon
                  titleAccess={t("look_preset_field.remove", { name })}
                />
              }
            />
          );
        })}
        <EditorButton
          size="small"
          disabled={readOnly}
          onClick={() => setOpen(true)}
        >
          {t("look_preset_field.browse")}
        </EditorButton>
      </FlexRow>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={t("look_preset_field.title")}
        minWidth="min(900px, 90vw)"
        actions={
          <EditorButton variant="contained" onClick={() => setOpen(false)}>
            {t("look_preset_field.done")}
          </EditorButton>
        }
      >
        <PresetPicker
          presets={presetCatalog.presets}
          companionIds={draft.presetIds}
          value={draft.lookPresetIds}
          onChange={handleChange}
          filter={filter}
          activeFamily={activeFamily}
        />
      </Dialog>
    </FlexColumn>
  );
};

export default ShotLookField;
