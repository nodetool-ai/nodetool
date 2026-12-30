import { memo, useCallback, useState, type MouseEvent } from "react";
import { useAudioTranslation } from "./i18n.js";

import { UndoIcon, RedoIcon, CropOutlinedIcon, DeleteOutlineOutlinedIcon, VolumeOffOutlinedIcon, TrendingUpOutlinedIcon, TrendingDownOutlinedIcon, HeightOutlinedIcon, VolumeUpOutlinedIcon, VolumeDownOutlinedIcon, SwapHorizOutlinedIcon, AutoFixHighOutlinedIcon, ExpandMoreIcon } from "@nodetool-ai/ui/icons";

import {
  Box,
  Caption,
  EditorButton,
  EditorMenu,
  EditorMenuItem,
  SPACING,
  Toolbar,
  ToolbarDivider,
  ToolbarGroup,
  ToolbarIconButton
} from "@nodetool-ai/ui";
import { AUDIO_EFFECTS, EFFECT_GROUPS } from "./audioEffects.js";

interface AudioEditorToolbarProps {
  hasSelection: boolean;
  canUndo: boolean;
  canRedo: boolean;
  saving: boolean;
  canSave: boolean;
  onTrim: () => void;
  onDelete: () => void;
  onSilence: () => void;
  onFadeIn: () => void;
  onFadeOut: () => void;
  onNormalize: () => void;
  onAmplify: () => void;
  onQuieten: () => void;
  onReverse: () => void;
  /** Open (or, for one-click effects, apply) an effect from the catalogue. */
  onEffect: (effectId: string) => void;
  /** Open "Transform with workflow" on the current sample. */
  onTransform?: () => void;
  /** Undo and Redo render only when both are given. In a workspace tab
   * they sit in the document bar instead, with Save. */
  onUndo?: () => void;
  onRedo?: () => void;
  onSave?: () => void;
  onDone?: () => void;
}

/**
 * The audio editor's command bar: history, selection edits, level edits, the
 * effects menu, and save. Transport and zoom live in `AudioTransportBar`
 * under the waveform. Memoized so it does not re-render on playback frames.
 * In a workspace tab only the edits and effects stay here.
 */
const AudioEditorToolbar = memo(function AudioEditorToolbar({
  hasSelection,
  canUndo,
  canRedo,
  saving,
  canSave,
  onTrim,
  onDelete,
  onSilence,
  onFadeIn,
  onFadeOut,
  onNormalize,
  onAmplify,
  onQuieten,
  onReverse,
  onEffect,
  onTransform,
  onUndo,
  onRedo,
  onSave,
  onDone
}: AudioEditorToolbarProps) {
  const { t } = useAudioTranslation();
  const [effectsAnchor, setEffectsAnchor] = useState<HTMLElement | null>(null);
  const openEffectsMenu = useCallback(
    (event: MouseEvent<HTMLElement>) => setEffectsAnchor(event.currentTarget),
    []
  );
  const closeEffectsMenu = useCallback(() => setEffectsAnchor(null), []);
  const pickEffect = useCallback(
    (effectId: string) => {
      setEffectsAnchor(null);
      onEffect(effectId);
    },
    [onEffect]
  );

  const scope = hasSelection
    ? t("audio_repair.toolbar.selectionScope")
    : t("audio_repair.toolbar.clipScope");

  return (
    <Toolbar
      role="toolbar"
      aria-label={t("toolbar.audioEdits")}
      sx={{ flexWrap: "wrap", py: SPACING.xs }}
    >
      {onUndo && onRedo && (
        <>
          <ToolbarGroup role="group" aria-label={t("toolbar.history")}>
            <ToolbarIconButton
              icon={<UndoIcon />}
              tooltip={t("toolbar.undo")}
              onClick={onUndo}
              disabled={!canUndo}
            />
            <ToolbarIconButton
              icon={<RedoIcon />}
              tooltip={t("toolbar.redo")}
              onClick={onRedo}
              disabled={!canRedo}
            />
          </ToolbarGroup>

          <ToolbarDivider />
        </>
      )}

      <ToolbarGroup role="group" aria-label={t("toolbar.selectionEdits")}>
        <ToolbarIconButton
          icon={<CropOutlinedIcon />}
          tooltip={t("toolbar.trim")}
          onClick={onTrim}
          disabled={!hasSelection}
        />
        <ToolbarIconButton
          icon={<DeleteOutlineOutlinedIcon />}
          tooltip={t("toolbar.delete")}
          onClick={onDelete}
          disabled={!hasSelection}
        />
        <ToolbarIconButton
          icon={<VolumeOffOutlinedIcon />}
          tooltip={t("toolbar.silence")}
          onClick={onSilence}
          disabled={!hasSelection}
        />
        <ToolbarIconButton
          icon={<TrendingUpOutlinedIcon />}
          tooltip={t("toolbar.fadeIn")}
          onClick={onFadeIn}
          disabled={!hasSelection}
        />
        <ToolbarIconButton
          icon={<TrendingDownOutlinedIcon />}
          tooltip={t("toolbar.fadeOut")}
          onClick={onFadeOut}
          disabled={!hasSelection}
        />
      </ToolbarGroup>

      <ToolbarDivider />

      <ToolbarGroup role="group" aria-label={t("toolbar.levelEdits")}>
        <ToolbarIconButton
          icon={<HeightOutlinedIcon />}
          tooltip={t("toolbar.normalize", { scope })}
          ariaLabel={t("toolbar.normalizeLabel")}
          onClick={onNormalize}
        />
        <ToolbarIconButton
          icon={<VolumeUpOutlinedIcon />}
          tooltip={t("toolbar.amplify", { scope })}
          ariaLabel={t("toolbar.amplifyLabel")}
          onClick={onAmplify}
        />
        <ToolbarIconButton
          icon={<VolumeDownOutlinedIcon />}
          tooltip={t("toolbar.quieten", { scope })}
          ariaLabel={t("toolbar.quietenLabel")}
          onClick={onQuieten}
        />
        <ToolbarIconButton
          icon={<SwapHorizOutlinedIcon />}
          tooltip={t("toolbar.reverse", { scope })}
          ariaLabel={t("toolbar.reverseLabel")}
          onClick={onReverse}
        />
      </ToolbarGroup>

      <ToolbarDivider />

      <EditorButton
        variant="text"
        color="inherit"
        density="compact"
        startIcon={<AutoFixHighOutlinedIcon />}
        endIcon={<ExpandMoreIcon />}
        onClick={openEffectsMenu}
        aria-haspopup="menu"
        aria-expanded={effectsAnchor ? "true" : undefined}
      >
        {t("toolbar.effects")}
      </EditorButton>
      <EditorMenu
        anchorEl={effectsAnchor}
        open={Boolean(effectsAnchor)}
        onClose={closeEffectsMenu}
      >
        {EFFECT_GROUPS.flatMap((group) => [
          <Caption
            key={`group-${group}`}
            component="li"
            role="presentation"
            color="secondary"
            sx={{ px: SPACING.lg, pt: SPACING.xs, pb: SPACING.micro }}
          >
            {t(`effects.groups.${group}`)}
          </Caption>,
          ...AUDIO_EFFECTS.filter((effect) => effect.group === group).map(
            (effect) => (
              <EditorMenuItem
                key={effect.id}
                onClick={() => pickEffect(effect.id)}
              >
                {t(`effects.${effect.id}.label`)}
                {effect.params.length > 0 ? "…" : ""}
              </EditorMenuItem>
            )
          )
        ])}
      </EditorMenu>

      {onTransform && (
        <EditorButton
          variant="text"
          color="inherit"
          density="compact"
          startIcon={<AutoFixHighOutlinedIcon />}
          onClick={onTransform}
          disabled={!canSave}
        >
          {t("toolbar.transform")}
        </EditorButton>
      )}

      {(onDone || onSave) && (
        <>
          <Box sx={{ flexGrow: 1 }} />

          <ToolbarGroup>
            {onDone && (
              <EditorButton
                variant="text"
                color="inherit"
                density="compact"
                onClick={onDone}
              >
                {t("toolbar.done")}
              </EditorButton>
            )}
            {onSave && (
              <EditorButton
                variant="contained"
                density="compact"
                disableElevation
                onClick={onSave}
                disabled={!canSave}
                loading={saving}
                disabledReason={
                  canSave ? undefined : t("toolbar.saveUnavailable")
                }
              >
                {saving ? t("toolbar.saving") : t("toolbar.save")}
              </EditorButton>
            )}
          </ToolbarGroup>
        </>
      )}
    </Toolbar>
  );
});

export default AudioEditorToolbar;
