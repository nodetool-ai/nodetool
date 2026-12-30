import { useCallback, useMemo, useState, type ReactElement, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { ArrowBackIcon, ArrowForwardIcon, DeleteOutlineIcon } from "@nodetool-ai/ui/icons";
import type { Shot } from "@nodetool-ai/protocol";
import { ResponsiveImage, VideoPlayer } from "@nodetool-ai/editor-kit/media";
import { Box, EditorButton, FlexColumn, FlexRow, SPACING, Text, TextArea, ToolbarIconButton } from "@nodetool-ai/ui";
import { useBoard, useStoryboardStore } from "./StoryboardStore.js";
import type { StoryboardEditorSlots, StoryboardViewProps } from "./StoryboardEditor.js";
import { draftFromShot, isDurationInvalid, shotPatchFromChangedDraft, type ShotDraft } from "./shotDraft.js";
import { isShotNavigationKey, navigateShots } from "./shotOrder.js";
import { ShotEditTable } from "./ShotEditTable.js";

import { useStoryboardPreview } from "./previewSequence.js";

type Props = StoryboardViewProps & { readonly slots?: StoryboardEditorSlots };

function ShotInspector({ shot, slots, ...props }: Props & { shot: Shot }): ReactElement {
  const { t } = useTranslation();
  const { readOnly, documentId, instance } = props;
  const updateShot = useStoryboardStore((state) => state.updateShot);
  const scene = useStoryboardStore((state) =>
    state.boards[documentId]?.screenplay?.scenes?.find((item) => item.id === shot.scene_id) ?? null
  );
  const looks = useStoryboardStore((state) => state.boards[documentId]?.look_preset_ids);
  const videoModelId = useStoryboardStore((state) => state.boards[documentId]?.videoModel?.id);
  const current = useMemo(() => draftFromShot(shot, scene), [shot, scene]);
  // Keep the text being typed (trailing spaces, partial numbers) until
  // another writer replaces this shot. Only valid changes enter the store.
  const [local, setLocal] = useState<{shot: Shot; draft: ShotDraft} | null>(null);
  const draft = local?.shot === shot ? local.draft : current;
  const change = useCallback((next: ShotDraft) => {
    if (readOnly) {
      return;
    }
    const patch = shotPatchFromChangedDraft(next, draft, shot);
    if (isDurationInvalid(next.durationSeconds)) {
      delete patch.duration_seconds;
      delete patch.duration_source;
    }
    if (Object.keys(patch).length) {
      updateShot(documentId, shot.id, patch);
    }
    const updated = instance.store.getState().boards[documentId]?.shots.find((item) => item.id === shot.id);
    if (updated) {
      setLocal({ shot: updated, draft: next });
    }
  }, [readOnly, draft, documentId, shot, updateShot, instance]);
  const LinkedScript = slots?.linkedScript;
  const Actions = slots?.shotActions;
  const acceptClip = useStoryboardStore((state) => state.acceptClipVersion);
  const acceptStill = useStoryboardStore((state) => state.acceptKeyframeVersion);
  return <FlexColumn gap={SPACING.lg}>
    {shot.clip ? <VideoPlayer locator={shot.clip} /> :
      shot.keyframe ? <ResponsiveImage locator={shot.keyframe} alt={shot.slug ?? shot.action} fit="contain" /> : null}
    {Actions && <Actions {...props} shot={shot} />}
    {!readOnly && <FlexRow gap={SPACING.sm} wrap>
      {shot.keyframe_versions?.map((still, index) => (
        <EditorButton key={still.asset_id ?? index} onClick={() => acceptStill(documentId, shot.id, index)}>
          <ResponsiveImage locator={still} thumbnail alt={t("editor.stillLabel", { number: index + 1 })} />
        </EditorButton>
      ))}
      {shot.clip_versions?.map((clip, index) => (
        <EditorButton key={clip.asset_id ?? index} onClick={() => acceptClip(documentId, shot.id, index)}>
          {t("editor.takeLabel", { number: index + 1 })}
        </EditorButton>
      ))}
    </FlexRow>}
    {LinkedScript && <LinkedScript {...props} shot={shot} />}
    <ShotEditTable
      shotId={shot.id}
      draft={draft}
      onChange={change}
      linksLines={Boolean(shot.script_line_ids?.length)}
      takesDuration={null}
      catalog={slots?.catalog}
      readOnly={readOnly}
      boardLookIds={looks}
      videoModelId={videoModelId}
    />
  </FlexColumn>;
}

export function StoryboardShots({ slots, ...props }: Props): ReactElement {
  const { t } = useTranslation();
  const { documentId, readOnly } = props;
  const { activeShotId, shots, brief } = useBoard(documentId);
  const selected = shots.find((shot) => shot.id === activeShotId) ?? shots[0];
  const setBrief = useStoryboardStore((state) => state.setBrief);
  const addShot = useStoryboardStore((state) => state.addShot);
  const removeShot = useStoryboardStore((state) => state.removeShot);
  const reorderShots = useStoryboardStore((state) => state.reorderShots);
  const selectShot = useStoryboardStore((state) => state.selectShot);
  const move = useCallback((index: number, step: number) => {
    const ids = shots.map(({id}) => id);
    const target = index + step;
    if (target >= 0 && target < ids.length && !readOnly) {
      [ids[index], ids[target]] = [ids[target], ids[index]];
      reorderShots(documentId, ids);
    }
  }, [documentId, shots, reorderShots, readOnly]);
  const navigate = useCallback((event: KeyboardEvent) => {
    if (isShotNavigationKey(event.key)) {
      event.preventDefault();
      selectShot(documentId, navigateShots(shots.map(({ id }) => id), selected?.id ?? null, event.key));
    }
  }, [documentId, selectShot, selected, shots]);
  const Preview = slots?.preview;
  const scene = useStoryboardPreview(props.instance.store, documentId, !!Preview);
  return <>
    <FlexColumn gap={SPACING.lg} sx={{ flex: 1, minWidth: 0, overflow: "auto", padding: SPACING.lg }}>
      <TextArea label={t("screens4_20.storyboardBoard.briefLabel")}
        placeholder={t("screens4_20.storyboardBoard.briefPlaceholder")}
        disabled={readOnly} value={brief} onChange={(value) => setBrief(documentId, value)} />
      {Preview && <Preview {...props} scene={scene} activeShotId={selected?.id ?? null} shots={shots} />}
      <Box role="group" aria-label={t("screens4_20.storyboardBoard.shotsGroupLabel")} onKeyDown={navigate}>
        {shots.map((shot, index) => (
          <FlexRow key={shot.id} gap={SPACING.sm} sx={{ paddingY: SPACING.xs }}>
            <EditorButton
              aria-pressed={selected?.id === shot.id}
              variant={selected?.id === shot.id ? "contained" : "text"}
              onClick={() => selectShot(documentId, shot.id)}
            >
              {shot.slug || t("editor.shotLabel", { number: index + 1 })}
            </EditorButton>
            <Text truncate>{shot.action}</Text>
            {!readOnly && <>
              <ToolbarIconButton ariaLabel={t("screens4_16.shotEditPanel.moveEarlier")} icon={<ArrowBackIcon />}
                disabled={index === 0} onClick={() => move(index, -1)} />
              <ToolbarIconButton ariaLabel={t("screens4_16.shotEditPanel.moveLater")} icon={<ArrowForwardIcon />}
                disabled={index === shots.length - 1} onClick={() => move(index, 1)} />
              <ToolbarIconButton ariaLabel={t("screens4_16.shotEditPanel.deleteShot")} icon={<DeleteOutlineIcon />}
                onClick={() => removeShot(documentId, shot.id)} />
            </>}
          </FlexRow>
        ))}
      </Box>
      {!readOnly && <EditorButton onClick={() => addShot(documentId)}>{t("screens4_20.storyboardBoard.addShot")}</EditorButton>}
    </FlexColumn>
    <FlexColumn sx={{ flex: 1, minWidth: 0, overflow: "auto", padding: SPACING.lg }}>
      {selected ? <ShotInspector key={selected.id} {...props} slots={slots} shot={selected} /> :
        <Text>{t("screens4_20.storyboardBoard.noShotsTitle")}</Text>}
    </FlexColumn>
  </>;
}
