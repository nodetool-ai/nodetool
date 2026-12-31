/**
 * Audio effects section for audio and midi clips: the real-time chain a clip
 * plays through before its track (`clip.audioEffects`), and an optional button
 * that opens the clip's audio in a host-supplied audio editor for offline edits.
 *
 * The chain plays live in the preview and renders the same in both exports
 * (see `preview/audioEffectNodes.ts` and the server mix). Every change is one
 * `patchClip` call, so each is one undo step.
 */

import React, { memo, useCallback, useRef, useState } from "react";
import {
  AddOutlinedIcon,
  ArrowDownwardOutlinedIcon,
  ArrowUpwardOutlinedIcon,
  ChevronRightOutlinedIcon,
  EditOutlinedIcon,
  ExpandMoreOutlinedIcon,
  GraphicEqOutlinedIcon
} from "@nodetool-ai/ui/icons";
import { useTranslation } from "react-i18next";
import {
  makeClipAudioEffect,
  type ClipAudioEffect,
  type TimelineClip,
  type TrackFilterEffect
} from "@nodetool-ai/timeline";

import { useTimelineStore } from "../../stores/TimelineStore.js";
import {
  Caption,
  Checkbox,
  CollapsibleSection,
  DeleteButton,
  EditorButton,
  EditorMenu,
  FlexColumn,
  FlexRow,
  MenuItemPrimitive,
  ToolbarIconButton,
  TruncatedText
} from "@nodetool-ai/ui";
import { SPACING } from "@nodetool-ai/ui/tokens";
import { usePersistedFold } from "./usePersistedFold.js";
import {
  INSPECTOR_ROW_BUTTON_CLASS,
  INSPECTOR_SECTION_BODY_CLASS,
  InspectorDivider,
  InspectorRow,
  InspectorSectionTitle,
  InspectorSelect,
  InspectorSliderRow
} from "./InspectorPrimitives.js";
import {
  CLIP_AUDIO_EFFECT_TYPES,
  CLIP_AUDIO_KNOBS,
  formatKnob,
  type ClipAudioKnob
} from "./clipAudioEffectKnobs.js";

const FILTER_MODE_KEYS = {
  lowpass: "audioEffects.filterModes.lowpass",
  highpass: "audioEffects.filterModes.highpass",
  bandpass: "audioEffects.filterModes.bandpass"
} as const;

const EFFECT_LABEL_KEYS: Record<ClipAudioEffect["type"], string> = {
  gain: "audioEffects.types.gain",
  eq3: "audioEffects.types.eq3",
  filter: "audioEffects.types.filter",
  compressor: "audioEffects.types.compressor",
  echo: "audioEffects.types.echo",
  reverb: "audioEffects.types.reverb",
  distortion: "audioEffects.types.distortion"
};

type EffectPatch = Record<string, number | string | boolean>;

interface EffectFieldsProps {
  effect: ClipAudioEffect;
  onPatch: (patch: EffectPatch) => void;
}

const EffectFields: React.FC<EffectFieldsProps> = memo(
  ({ effect, onPatch }) => {
    const { t } = useTranslation();
    // The table is keyed by type, so the knobs read fields `effect` carries.
    const knobs = CLIP_AUDIO_KNOBS[
      effect.type
    ] as ClipAudioKnob<ClipAudioEffect>[];
    const values = effect as unknown as Record<string, number>;
    return (
      <FlexColumn gap={SPACING.xs}>
        {effect.type === "filter" && (
          <InspectorRow label={t("pass3_23.audioEffects.mode")}>
            <InspectorSelect
              label={t("pass3_23.audioEffects.filterMode")}
              value={effect.mode}
              options={Object.entries(FILTER_MODE_KEYS).map(([value, key]) => ({
                value,
                label: t(`pass3_23.${key}`)
              }))}
              onChange={(mode) =>
                onPatch({ mode: mode as TrackFilterEffect["mode"] })
              }
            />
          </InspectorRow>
        )}
        {knobs.map((knob) => {
          const key = String(knob.key);
          const value = values[key];
          return (
            <InspectorSliderRow
              key={key}
              label={t(`pass3_23.audioEffects.knobs.${knob.key}`, {
                defaultValue: knob.label
              })}
              min={knob.min}
              max={knob.max}
              step={knob.step}
              value={value}
              origin={knob.origin}
              display={formatKnob(knob, value)}
              onChange={(next) => onPatch({ [key]: next })}
            />
          );
        })}
      </FlexColumn>
    );
  }
);
EffectFields.displayName = "EffectFields";

interface EffectRowProps {
  effect: ClipAudioEffect;
  isFirst: boolean;
  isLast: boolean;
  expanded: boolean;
  onExpand: (id: string) => void;
  onPatch: (id: string, patch: EffectPatch) => void;
  onRemove: (id: string) => void;
  onMove: (id: string, delta: -1 | 1) => void;
}

/** One effect's header and, when expanded, its sliders. */
const EffectRow: React.FC<EffectRowProps> = memo(
  ({
    effect,
    isFirst,
    isLast,
    expanded,
    onExpand,
    onPatch,
    onRemove,
    onMove
  }) => {
    const { t } = useTranslation();
    const { id } = effect;
    const name = t(`pass3_23.${EFFECT_LABEL_KEYS[effect.type]}`);
    const patch = useCallback(
      (next: EffectPatch) => onPatch(id, next),
      [id, onPatch]
    );

    return (
      <FlexColumn
        gap={SPACING.xs}
        className="nt-timeline-inspector-divided-row"
      >
        <FlexRow align="center" gap={SPACING.micro}>
          <label className="nt-timeline-inspector-checkbox-wrap">
            <Checkbox
              compact
              size="small"
              checked={effect.enabled}
              onChange={(_, enabled) => onPatch(id, { enabled })}
            />
            <span className="nt-timeline-inspector-sr-only">
              {t("pass3_23.audioEffects.enabledLabel", { name })}
            </span>
          </label>
          <EditorButton
            variant="text"
            size="small"
            aria-expanded={expanded}
            onClick={() => onExpand(id)}
            startIcon={
              expanded ? (
                <ExpandMoreOutlinedIcon />
              ) : (
                <ChevronRightOutlinedIcon />
              )
            }
            className="nt-timeline-inspector-expand-btn"
            data-enabled={effect.enabled}
          >
            <TruncatedText
              component="span"
              className="nt-timeline-inspector-label-text"
            >
              {name}
            </TruncatedText>
          </EditorButton>
          <ToolbarIconButton
            icon={<ArrowUpwardOutlinedIcon />}
            tooltip={t("pass3_23.audioEffects.moveEarlier")}
            aria-label={t("pass3_23.audioEffects.moveUp", { name })}
            size="small"
            disabled={isFirst}
            onClick={() => onMove(id, -1)}
          />
          <ToolbarIconButton
            icon={<ArrowDownwardOutlinedIcon />}
            tooltip={t("pass3_23.audioEffects.moveLater")}
            aria-label={t("pass3_23.audioEffects.moveDown", { name })}
            size="small"
            disabled={isLast}
            onClick={() => onMove(id, 1)}
          />
          <DeleteButton
            onClick={() => onRemove(id)}
            tooltip={t("pass3_23.audioEffects.remove", { name })}
            ariaLabel={t("pass3_23.audioEffects.remove", { name })}
            iconVariant="clear"
            className={INSPECTOR_ROW_BUTTON_CLASS}
          />
        </FlexRow>
        {expanded && <EffectFields effect={effect} onPatch={patch} />}
      </FlexColumn>
    );
  }
);
EffectRow.displayName = "EffectRow";

export interface ClipAudioEditorDialogRenderProps {
  clipId: string;
  clipName: string;
  assetId: string;
  replaceClipOutput: (clipId: string, assetId: string) => void;
  sourceWindow: { start: number; end: number };
  onClose: () => void;
}

export interface ClipAudioEffectsProps {
  clip: TimelineClip;
  /** Optional host-provided offline audio editor modal. */
  renderAudioEditorDialog?: (
    props: ClipAudioEditorDialogRenderProps
  ) => React.ReactNode;
}

export const ClipAudioEffects: React.FC<ClipAudioEffectsProps> = memo(
  ({ clip, renderAudioEditorDialog }) => {
    const { t } = useTranslation();
    const patchClip = useTimelineStore((s) => s.patchClip);
    const replaceClipOutput = useTimelineStore((s) => s.replaceClipOutput);
    const [open, setOpen] = usePersistedFold("audioEffects");
    const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
    const [expandedId, setExpandedId] = useState<string | null>(null);
    const [editorOpen, setEditorOpen] = useState(false);

    // Handlers merge onto the latest clip without changing identity per edit.
    const clipRef = useRef(clip);
    clipRef.current = clip;

    const setEffects = useCallback(
      (audioEffects: ClipAudioEffect[]) => {
        patchClip(clipRef.current.id, { audioEffects });
      },
      [patchClip]
    );

    const handleAdd = (type: ClipAudioEffect["type"]) => {
      const effect = makeClipAudioEffect(type);
      setEffects([...(clipRef.current.audioEffects ?? []), effect]);
      setExpandedId(effect.id);
      setMenuAnchor(null);
    };

    const expandEffect = useCallback((id: string) => {
      setExpandedId((current) => (current === id ? null : id));
    }, []);

    const patchEffect = useCallback(
      (id: string, patch: EffectPatch) => {
        setEffects(
          (clipRef.current.audioEffects ?? []).map((effect) =>
            // The patch comes from this effect type's own controls.
            effect.id === id
              ? ({ ...effect, ...patch } as ClipAudioEffect)
              : effect
          )
        );
      },
      [setEffects]
    );

    const removeEffect = useCallback(
      (id: string) => {
        setEffects(
          (clipRef.current.audioEffects ?? []).filter(
            (effect) => effect.id !== id
          )
        );
      },
      [setEffects]
    );

    const moveEffect = useCallback(
      (id: string, delta: -1 | 1) => {
        const effects = [...(clipRef.current.audioEffects ?? [])];
        const from = effects.findIndex((effect) => effect.id === id);
        const to = from + delta;
        if (from < 0 || to < 0 || to >= effects.length) return;
        [effects[from], effects[to]] = [effects[to], effects[from]];
        setEffects(effects);
      },
      [setEffects]
    );

    const closeEditor = useCallback(() => setEditorOpen(false), []);

    const effects = clip.audioEffects ?? [];
    const canEditAudio =
      Boolean(renderAudioEditorDialog) &&
      clip.mediaType === "audio" &&
      !!clip.currentAssetId;
    const inPointMs = clip.inPointMs ?? 0;
    const sourceWindow = {
      start: inPointMs / 1000,
      end: (clip.outPointMs ?? inPointMs + clip.durationMs) / 1000
    };

    return (
      <>
        <InspectorDivider />
        <CollapsibleSection
          title={
            <FlexRow align="center" gap={SPACING.md}>
              <InspectorSectionTitle
                title={t("pass3_23.audioEffects.title")}
                icon={<GraphicEqOutlinedIcon />}
              />
              {effects.length > 0 && (
                <Caption color="muted">
                  {t("pass3_23.audioEffects.activeCount", {
                    active: effects.filter((effect) => effect.enabled).length,
                    total: effects.length
                  })}
                </Caption>
              )}
            </FlexRow>
          }
          open={open}
          onToggle={setOpen}
          unmountOnExit
        >
          <FlexColumn gap={SPACING.md} className={INSPECTOR_SECTION_BODY_CLASS}>
            <FlexRow align="center" gap={SPACING.xs}>
              <EditorButton
                size="small"
                variant="text"
                startIcon={<AddOutlinedIcon />}
                onClick={(event) => setMenuAnchor(event.currentTarget)}
                aria-haspopup="menu"
                aria-expanded={Boolean(menuAnchor)}
              >
                {t("pass3_23.audioEffects.add")}
              </EditorButton>
              {canEditAudio && (
                <EditorButton
                  size="small"
                  variant="text"
                  startIcon={<EditOutlinedIcon />}
                  onClick={() => setEditorOpen(true)}
                >
                  {t("pass3_23.audioEffects.editAudio")}
                </EditorButton>
              )}
            </FlexRow>
            <EditorMenu
              anchorEl={menuAnchor}
              open={Boolean(menuAnchor)}
              onClose={() => setMenuAnchor(null)}
            >
              {CLIP_AUDIO_EFFECT_TYPES.map((type) => (
                <MenuItemPrimitive
                  key={type}
                  label={t(`pass3_23.${EFFECT_LABEL_KEYS[type]}`)}
                  onClick={() => handleAdd(type)}
                />
              ))}
            </EditorMenu>
            {effects.length === 0 && (
              <Caption color="muted">
                {t("pass3_23.audioEffects.empty")}
                {canEditAudio && ` ${t("pass3_23.audioEffects.emptyEditHint")}`}
              </Caption>
            )}
            {effects.map((effect, index) => (
              <EffectRow
                key={effect.id}
                effect={effect}
                isFirst={index === 0}
                isLast={index === effects.length - 1}
                expanded={effect.id === expandedId}
                onExpand={expandEffect}
                onPatch={patchEffect}
                onRemove={removeEffect}
                onMove={moveEffect}
              />
            ))}
          </FlexColumn>
        </CollapsibleSection>
        {editorOpen &&
          clip.currentAssetId &&
          renderAudioEditorDialog?.({
            clipId: clip.id,
            clipName: clip.name,
            assetId: clip.currentAssetId,
            replaceClipOutput,
            sourceWindow,
            onClose: closeEditor
          })}
      </>
    );
  }
);

ClipAudioEffects.displayName = "ClipAudioEffects";
