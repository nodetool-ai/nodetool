/**
 * ClipAdjustments
 *
 * Playback adjustments shared by imported and generated clips. Audio and MIDI
 * clips get Audio controls because both travel through AudioGraph. Clips that
 * draw pixels get Render, Transform, Effects, Mask and Matte controls in the
 * Effect Controls panel and the Color section in the Color panel, because
 * those fields are applied by the compositor.
 *
 * Section fold state is persisted (shared keys with the rest of the inspector)
 * so a panel stays open/closed across selections.
 */

import React, { memo, useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  LayersOutlinedIcon,
  OpenWithOutlinedIcon,
  RestartAltOutlinedIcon,
  VolumeUpOutlinedIcon,
  WbSunnyOutlinedIcon
} from "@nodetool-ai/ui/icons";

import type {
  BlendMode,
  ClipColorEffect,
  ClipCrop,
  ClipEffect,
  ClipTransform,
  TimelineClip
} from "@nodetool-ai/timeline";
import {
  clearKeyframes,
  hasCrop,
  isCropUsable,
  parseClipFadeShape
} from "@nodetool-ai/timeline";
import { BLEND_MODE_TUPLE } from "@nodetool-ai/protocol/blend-modes";

import { useTimelineStore } from "../../stores/TimelineStore.js";
import { CLIP_FADE_SHAPE_OPTIONS } from "../fadeShapes.js";
import { CollapsibleSection, FlexColumn } from "@nodetool-ai/ui";
import { usePersistedFold } from "./usePersistedFold.js";
import {
  INSPECTOR_SECTION_CONTENT_CLASS,
  InspectorDivider,
  InspectorPillInput,
  InspectorRow,
  InspectorSectionTitle,
  InspectorSelect,
  InspectorSliderRow,
  InspectorToggleRow
} from "./InspectorPrimitives.js";
import {
  parseFiniteNumber,
  parseSeconds
} from "./InspectorPrimitives.helpers.js";
import {
  ClipAudioEffects,
  type ClipAudioEditorDialogRenderProps
} from "./ClipAudioEffects.js";
import { ClipEffectsList } from "./ClipEffectsList.js";
import { KeyframedPropertyRow } from "./KeyframedPropertyRow.js";
import {
  OPACITY_ROW,
  POSITION_ROW,
  ROTATION_ROW,
  SCALE_ROW
} from "./keyframeRows.js";

// ── Effect IDs ─────────────────────────────────────────────────────────────

/** Stable IDs so the inspector-owned effects round-trip in `clip.effects`. */
const COLOR_EFFECT_ID = "inspector:color";

const IDENTITY_TRANSFORM: ClipTransform = {
  position: { x: 0, y: 0 },
  scale: { x: 1, y: 1 },
  rotation: 0,
  anchor: { x: 0.5, y: 0.5 }
};

const TRANSFORM_KEYFRAMES = [
  "offsetX",
  "offsetY",
  "scale",
  "rotation"
] as const;

const NO_CROP: ClipCrop = { left: 0, right: 0, top: 0, bottom: 0 };

/** The edge opposite each one, which is what limits how far it can be dragged. */
const CROP_OPPOSITE: Record<keyof ClipCrop, keyof ClipCrop> = {
  left: "right",
  right: "left",
  top: "bottom",
  bottom: "top"
};

/**
 * How far this edge can come in before the pair keeps no picture. Stopping a
 * few percent short leaves a sliver to drag back from — a slider pinned at the
 * exact limit has nowhere to go but out.
 */
function cropMax(crop: ClipCrop, edge: keyof ClipCrop): number {
  return Math.max(0, 0.95 - crop[CROP_OPPOSITE[edge]]);
}

const cropDisplay = (value: number) => `${Math.round(value * 100)}%`;

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

function findColorEffect(clip: TimelineClip): ClipColorEffect | undefined {
  return clip.effects?.find(
    (e): e is ClipColorEffect => e.type === "color" && e.id === COLOR_EFFECT_ID
  );
}
function upsertEffect(
  effects: ClipEffect[] | undefined,
  next: ClipEffect
): ClipEffect[] {
  const existing = effects ?? [];
  const idx = existing.findIndex((e) => e.id === next.id);
  if (idx >= 0) {
    const out = [...existing];
    out[idx] = next;
    return out;
  }
  return [...existing, next];
}

// ── Styles ─────────────────────────────────────────────────────────────────

// Hoisted so InspectorPillInput's memo holds: an inline literal would be a
// fresh reference every render, re-rendering every pill whenever one changed.
const SCRUB_SECONDS = { step: 0.02, min: 0 };

// ── Component ──────────────────────────────────────────────────────────────

/** Which panel the sections render in. */
export type ClipAdjustmentsPart = "effectControls" | "color";

export interface ClipAdjustmentsProps {
  clip: TimelineClip;
  /**
   * `effectControls`: Audio for audio and midi clips, otherwise Render,
   * Transform, Effects, Mask and Matte. `color`: the Color section of a clip
   * that draws pixels, and nothing for a sounding clip.
   */
  part?: ClipAdjustmentsPart;
  /** Optional host-provided Mask & Matte section (requires AI/server models). */
  renderMaskMatte?: (clip: TimelineClip) => React.ReactNode;
  /** Optional host-provided offline audio editor modal for audio clips. */
  renderAudioEditorDialog?: (
    props: ClipAudioEditorDialogRenderProps
  ) => React.ReactNode;
}

/**
 * The clip's adjustment sections for one panel. The Effect Controls part
 * leads with an {@link InspectorDivider}; the caller supplies the trailing one.
 */
export const ClipAdjustments: React.FC<ClipAdjustmentsProps> = memo(
  ({ clip, part = "effectControls", renderMaskMatte, renderAudioEditorDialog }) => {
    const { t } = useTranslation();
    const patchClip = useTimelineStore((s) => s.patchClip);

    const [renderOpen, setRenderOpen] = usePersistedFold("render");
    const [transformOpen, setTransformOpen] = usePersistedFold("transform");
    const [colorOpen, setColorOpen] = usePersistedFold("color", true);

    const isSounding = clip.mediaType === "audio" || clip.mediaType === "midi";
    const isMidi = clip.mediaType === "midi";
    // A locked clip or a clip on a locked track keeps its level and fades,
    // as setClipsGain and the native editor decide.
    const trackLocked = useTimelineStore(
      (s) => s.tracks.find((t) => t.id === clip.trackId)?.locked ?? false
    );
    const levelsLocked = !!clip.locked || trackLocked;
    const isOverlay = clip.mediaType === "overlay";

    // Latest-clip ref: lets the handlers below stay referentially stable
    // across re-renders of the same clip (deps keyed on clip.id, not on
    // `clip` itself) while still merging onto its current fields — otherwise
    // every memoized row (InspectorSliderRow, InspectorPillInput…) would
    // re-render on every keystroke in any other row, since a handler that
    // closed over `clip` directly gets a new identity on every patch.
    const clipRef = useRef(clip);
    clipRef.current = clip;

    const onPatchNumber = useCallback(
      (field: string, raw: string, min?: number, max?: number) => {
        const parsed = parseFiniteNumber(raw);
        if (parsed === null) return;
        const value =
          min != null && max != null ? clamp(parsed, min, max) : parsed;
        patchClip(clipRef.current.id, { [field]: value });
      },
      [patchClip]
    );

    // ── Render section ─────────────────────────────────────────────────────

    const handleBlendModeChange = useCallback(
      (value: string) => patchClip(clip.id, { blendMode: value as BlendMode }),
      [clip.id, patchClip]
    );
    const handleVolumeChange = useCallback(
      (value: number) => patchClip(clip.id, { volumeDb: value }),
      [clip.id, patchClip]
    );
    const handleMutedChange = useCallback(
      (next: boolean) => patchClip(clip.id, { muted: next }),
      [clip.id, patchClip]
    );
    const handleFadeInCommit = useCallback(
      (raw: string) => {
        const ms = parseSeconds(raw);
        if (ms == null) return;
        onPatchNumber(
          "fadeInMs",
          String(ms),
          0,
          Math.floor(clipRef.current.durationMs / 2)
        );
      },
      [onPatchNumber]
    );
    const handleFadeInShapeChange = useCallback(
      (value: string) =>
        patchClip(clip.id, { fadeInShape: parseClipFadeShape(value) }),
      [clip.id, patchClip]
    );
    const handleFadeOutShapeChange = useCallback(
      (value: string) =>
        patchClip(clip.id, { fadeOutShape: parseClipFadeShape(value) }),
      [clip.id, patchClip]
    );
    const handleFadeOutCommit = useCallback(
      (raw: string) => {
        const ms = parseSeconds(raw);
        if (ms == null) return;
        onPatchNumber(
          "fadeOutMs",
          String(ms),
          0,
          Math.floor(clipRef.current.durationMs / 2)
        );
      },
      [onPatchNumber]
    );

    // ── Transform section ──────────────────────────────────────────────────

    const setTransform = useCallback(
      (next: ClipTransform) => patchClip(clip.id, { transform: next }),
      [clip.id, patchClip]
    );
    const handleAnchorXChange = useCallback(
      (value: number) => {
        const t = clipRef.current.transform ?? IDENTITY_TRANSFORM;
        setTransform({ ...t, anchor: { ...t.anchor, x: value } });
      },
      [setTransform]
    );
    const handleAnchorYChange = useCallback(
      (value: number) => {
        const t = clipRef.current.transform ?? IDENTITY_TRANSFORM;
        setTransform({ ...t, anchor: { ...t.anchor, y: value } });
      },
      [setTransform]
    );
    const handleBorderRadiusChange = useCallback(
      (value: number) => patchClip(clip.id, { borderRadius: value }),
      [clip.id, patchClip]
    );
    // A crop is stored as four insets, so one slider writes one edge and leaves
    // the other three alone. Dragging an edge past what its opposite leaves is
    // refused by the slider's own max rather than by a validation message: the
    // pair has to keep some picture between them.
    const setCropEdge = useCallback(
      (edge: keyof ClipCrop, value: number) => {
        const current = clipRef.current.crop ?? NO_CROP;
        const next = { ...current, [edge]: value };
        patchClip(clipRef.current.id, {
          crop: isCropUsable(next) && hasCrop(next) ? next : undefined
        });
      },
      [patchClip]
    );
    const handleCropLeftChange = useCallback(
      (v: number) => setCropEdge("left", v),
      [setCropEdge]
    );
    const handleCropRightChange = useCallback(
      (v: number) => setCropEdge("right", v),
      [setCropEdge]
    );
    const handleCropTopChange = useCallback(
      (v: number) => setCropEdge("top", v),
      [setCropEdge]
    );
    const handleCropBottomChange = useCallback(
      (v: number) => setCropEdge("bottom", v),
      [setCropEdge]
    );
    const handleResetTransform = useCallback(
      () =>
        patchClip(clip.id, {
          transform: undefined,
          borderRadius: undefined,
          crop: undefined,
          // Reset means the clip sits still again, as in Premiere.
          animations: clearKeyframes(clipRef.current, TRANSFORM_KEYFRAMES)
        }),
      [clip.id, patchClip]
    );

    // ── Color section ──────────────────────────────────────────────────────

    const updateColor = useCallback(
      (patch: Partial<ClipColorEffect>): void => {
        const current = findColorEffect(clipRef.current);
        const next: ClipColorEffect = {
          id: COLOR_EFFECT_ID,
          type: "color",
          enabled: current?.enabled ?? false,
          brightness: current?.brightness,
          contrast: current?.contrast,
          saturation: current?.saturation,
          hue: current?.hue,
          temperature: current?.temperature,
          tint: current?.tint,
          shadows: current?.shadows,
          highlights: current?.highlights,
          ...patch
        };
        patchClip(clipRef.current.id, {
          effects: upsertEffect(clipRef.current.effects, next)
        });
      },
      [patchClip]
    );
    const handleColorEnabledChange = useCallback(
      (next: boolean) => updateColor({ enabled: next }),
      [updateColor]
    );
    const handleBrightnessChange = useCallback(
      (value: number) => updateColor({ brightness: value }),
      [updateColor]
    );
    const handleContrastChange = useCallback(
      (value: number) => updateColor({ contrast: value }),
      [updateColor]
    );
    const handleSaturationChange = useCallback(
      (value: number) => updateColor({ saturation: value }),
      [updateColor]
    );
    const handleHueChange = useCallback(
      (value: number) => updateColor({ hue: value }),
      [updateColor]
    );
    const handleTemperatureChange = useCallback(
      (value: number) => updateColor({ temperature: value }),
      [updateColor]
    );
    const handleTintChange = useCallback(
      (value: number) => updateColor({ tint: value }),
      [updateColor]
    );
    const handleShadowsChange = useCallback(
      (value: number) => updateColor({ shadows: value }),
      [updateColor]
    );
    const handleHighlightsChange = useCallback(
      (value: number) => updateColor({ highlights: value }),
      [updateColor]
    );
    const handleClearColor = useCallback(
      () =>
        patchClip(clipRef.current.id, {
          effects: clipRef.current.effects?.filter(
            (e) => e.id !== COLOR_EFFECT_ID
          )
        }),
      [patchClip]
    );

    // ── Derived display values ──────────────────────────────────────────────

    const transform = clip.transform ?? IDENTITY_TRANSFORM;
    const crop = clip.crop ?? NO_CROP;
    const color = findColorEffect(clip);
    const colorEnabled = color?.enabled ?? false;
    const blendModeOptions = BLEND_MODE_TUPLE.map((value) => ({
      value,
      label: t(
        `pass3_22.timeline.inspector.clipAdjustments.blendModes.${value}`
      )
    }));
    const fadeShapeOptions = CLIP_FADE_SHAPE_OPTIONS.map((option) => ({
      ...option,
      label: t(
        `pass3_22.timeline.inspector.clipAdjustments.fadeShapes.${option.value}`
      )
    }));

    const effectControls = part === "effectControls";

    return (
      <>
        {effectControls && (
        <>
        <InspectorDivider />
        <CollapsibleSection
          title={
            <InspectorSectionTitle
              title={
                isSounding
                  ? t("pass3_22.timeline.inspector.clipAdjustments.audio")
                  : t("pass3_22.timeline.inspector.clipAdjustments.render")
              }
              icon={
                isSounding ? <VolumeUpOutlinedIcon /> : <LayersOutlinedIcon />
              }
            />
          }
          open={renderOpen}
          onToggle={setRenderOpen}
          unmountOnExit
        >
          <FlexColumn className={INSPECTOR_SECTION_CONTENT_CLASS}>
            {!isSounding && (
              <KeyframedPropertyRow clip={clip} row={OPACITY_ROW} />
            )}
            {isOverlay && !isSounding && (
              <InspectorRow
                label={t("pass3_22.timeline.inspector.clipAdjustments.blend")}
              >
                <InspectorSelect
                  label={t(
                    "pass3_22.timeline.inspector.clipAdjustments.blendMode"
                  )}
                  value={clip.blendMode ?? "normal"}
                  options={blendModeOptions}
                  onChange={handleBlendModeChange}
                />
              </InspectorRow>
            )}
            {isSounding && (
              <>
                {isMidi && (
                  <InspectorToggleRow
                    label={t(
                      "pass3_22.timeline.inspector.clipAdjustments.mute"
                    )}
                    checked={!!clip.muted}
                    onChange={handleMutedChange}
                  />
                )}
                <InspectorSliderRow
                  label={t(
                    "pass3_22.timeline.inspector.clipAdjustments.volume"
                  )}
                  min={-60}
                  max={12}
                  step={0.5}
                  value={clip.volumeDb ?? 0}
                  origin={0}
                  display={`${(clip.volumeDb ?? 0).toFixed(1)} dB`}
                  disabled={levelsLocked}
                  onChange={handleVolumeChange}
                />
                <InspectorRow
                  label={t(
                    "pass3_22.timeline.inspector.clipAdjustments.fadeIn"
                  )}
                >
                  <InspectorPillInput
                    value={((clip.fadeInMs ?? 0) / 1000).toFixed(2)}
                    unit="s"
                    scrub={SCRUB_SECONDS}
                    onCommit={handleFadeInCommit}
                    disabled={levelsLocked}
                    ariaLabel={t(
                      "pass3_22.timeline.inspector.clipAdjustments.fadeInSeconds"
                    )}
                  />
                  <InspectorSelect
                    label={t(
                      "pass3_22.timeline.inspector.clipAdjustments.fadeInShape"
                    )}
                    value={parseClipFadeShape(clip.fadeInShape)}
                    options={fadeShapeOptions}
                    disabled={levelsLocked}
                    onChange={handleFadeInShapeChange}
                  />
                </InspectorRow>
                <InspectorRow
                  label={t(
                    "pass3_22.timeline.inspector.clipAdjustments.fadeOut"
                  )}
                >
                  <InspectorPillInput
                    value={((clip.fadeOutMs ?? 0) / 1000).toFixed(2)}
                    unit="s"
                    scrub={SCRUB_SECONDS}
                    onCommit={handleFadeOutCommit}
                    disabled={levelsLocked}
                    ariaLabel={t(
                      "pass3_22.timeline.inspector.clipAdjustments.fadeOutSeconds"
                    )}
                  />
                  <InspectorSelect
                    label={t(
                      "pass3_22.timeline.inspector.clipAdjustments.fadeOutShape"
                    )}
                    value={parseClipFadeShape(clip.fadeOutShape)}
                    options={fadeShapeOptions}
                    disabled={levelsLocked}
                    onChange={handleFadeOutShapeChange}
                  />
                </InspectorRow>
              </>
            )}
          </FlexColumn>
        </CollapsibleSection>
        </>
        )}

        {effectControls && !isSounding && (
          <>
            <InspectorDivider />
            <CollapsibleSection
              title={
                <InspectorSectionTitle
                  title={t(
                    "pass3_22.timeline.inspector.clipAdjustments.transform"
                  )}
                  icon={<OpenWithOutlinedIcon />}
                  action={{
                    icon: <RestartAltOutlinedIcon />,
                    label: t(
                      "pass3_22.timeline.inspector.clipAdjustments.resetTransform"
                    ),
                    onClick: handleResetTransform
                  }}
                />
              }
              open={transformOpen}
              onToggle={setTransformOpen}
              unmountOnExit
            >
              <FlexColumn className={INSPECTOR_SECTION_CONTENT_CLASS}>
                <KeyframedPropertyRow clip={clip} row={POSITION_ROW} />
                <KeyframedPropertyRow clip={clip} row={SCALE_ROW} />
                <KeyframedPropertyRow clip={clip} row={ROTATION_ROW} />
                <InspectorSliderRow
                  label={t(
                    "pass3_22.timeline.inspector.clipAdjustments.anchorX"
                  )}
                  min={0}
                  max={1}
                  step={0.01}
                  value={transform.anchor.x}
                  origin={0.5}
                  display={transform.anchor.x.toFixed(2)}
                  onChange={handleAnchorXChange}
                />
                <InspectorSliderRow
                  label={t(
                    "pass3_22.timeline.inspector.clipAdjustments.anchorY"
                  )}
                  min={0}
                  max={1}
                  step={0.01}
                  value={transform.anchor.y}
                  origin={0.5}
                  display={transform.anchor.y.toFixed(2)}
                  onChange={handleAnchorYChange}
                />
                <InspectorSliderRow
                  label={t(
                    "pass3_22.timeline.inspector.clipAdjustments.radius"
                  )}
                  min={0}
                  max={500}
                  step={1}
                  value={clip.borderRadius ?? 0}
                  display={`${(clip.borderRadius ?? 0).toFixed(0)}px`}
                  onChange={handleBorderRadiusChange}
                  origin={0}
                />
                <InspectorDivider />
                <InspectorSliderRow
                  label={t(
                    "pass3_22.timeline.inspector.clipAdjustments.cropLeft"
                  )}
                  min={0}
                  max={cropMax(crop, "left")}
                  step={0.005}
                  value={crop.left}
                  display={cropDisplay(crop.left)}
                  onChange={handleCropLeftChange}
                  origin={0}
                />
                <InspectorSliderRow
                  label={t(
                    "pass3_22.timeline.inspector.clipAdjustments.cropRight"
                  )}
                  min={0}
                  max={cropMax(crop, "right")}
                  step={0.005}
                  value={crop.right}
                  display={cropDisplay(crop.right)}
                  onChange={handleCropRightChange}
                  origin={0}
                />
                <InspectorSliderRow
                  label={t(
                    "pass3_22.timeline.inspector.clipAdjustments.cropTop"
                  )}
                  min={0}
                  max={cropMax(crop, "top")}
                  step={0.005}
                  value={crop.top}
                  display={cropDisplay(crop.top)}
                  onChange={handleCropTopChange}
                  origin={0}
                />
                <InspectorSliderRow
                  label={t(
                    "pass3_22.timeline.inspector.clipAdjustments.cropBottom"
                  )}
                  min={0}
                  max={cropMax(crop, "bottom")}
                  step={0.005}
                  value={crop.bottom}
                  display={cropDisplay(crop.bottom)}
                  onChange={handleCropBottomChange}
                  origin={0}
                />
              </FlexColumn>
            </CollapsibleSection>
          </>
        )}

        {part === "color" && !isSounding && (
          <>
            <CollapsibleSection
              title={
                <InspectorSectionTitle
                  title={t("pass3_22.timeline.inspector.clipAdjustments.color")}
                  icon={<WbSunnyOutlinedIcon />}
                  checked={colorEnabled}
                  onCheckedChange={handleColorEnabledChange}
                  action={{
                    icon: <RestartAltOutlinedIcon />,
                    label: t(
                      "pass3_22.timeline.inspector.clipAdjustments.resetColor"
                    ),
                    onClick: handleClearColor,
                    disabled: !color
                  }}
                />
              }
              open={colorOpen}
              onToggle={setColorOpen}
              unmountOnExit
            >
              <FlexColumn className={INSPECTOR_SECTION_CONTENT_CLASS}>
                <InspectorSliderRow
                  label={t(
                    "pass3_22.timeline.inspector.clipAdjustments.brightness"
                  )}
                  min={-1}
                  max={1}
                  step={0.01}
                  value={color?.brightness ?? 0}
                  origin={0}
                  display={(color?.brightness ?? 0).toFixed(2)}
                  disabled={!colorEnabled}
                  onChange={handleBrightnessChange}
                />
                <InspectorSliderRow
                  label={t(
                    "pass3_22.timeline.inspector.clipAdjustments.contrast"
                  )}
                  min={0}
                  max={4}
                  step={0.01}
                  value={color?.contrast ?? 1}
                  origin={1}
                  display={(color?.contrast ?? 1).toFixed(2)}
                  disabled={!colorEnabled}
                  onChange={handleContrastChange}
                />
                <InspectorSliderRow
                  label={t(
                    "pass3_22.timeline.inspector.clipAdjustments.saturation"
                  )}
                  min={0}
                  max={4}
                  step={0.01}
                  value={color?.saturation ?? 1}
                  origin={1}
                  display={(color?.saturation ?? 1).toFixed(2)}
                  disabled={!colorEnabled}
                  onChange={handleSaturationChange}
                />
                <InspectorSliderRow
                  label={t("pass3_22.timeline.inspector.clipAdjustments.hue")}
                  min={-180}
                  max={180}
                  step={1}
                  value={color?.hue ?? 0}
                  origin={0}
                  display={`${(color?.hue ?? 0).toFixed(0)}°`}
                  disabled={!colorEnabled}
                  onChange={handleHueChange}
                />
                <InspectorSliderRow
                  label={t(
                    "pass3_22.timeline.inspector.clipAdjustments.temperature"
                  )}
                  min={-1}
                  max={1}
                  step={0.01}
                  value={color?.temperature ?? 0}
                  origin={0}
                  display={(color?.temperature ?? 0).toFixed(2)}
                  disabled={!colorEnabled}
                  onChange={handleTemperatureChange}
                />
                <InspectorSliderRow
                  label={t("pass3_22.timeline.inspector.clipAdjustments.tint")}
                  min={-1}
                  max={1}
                  step={0.01}
                  value={color?.tint ?? 0}
                  origin={0}
                  display={(color?.tint ?? 0).toFixed(2)}
                  disabled={!colorEnabled}
                  onChange={handleTintChange}
                />
                <InspectorSliderRow
                  label={t(
                    "pass3_22.timeline.inspector.clipAdjustments.shadows"
                  )}
                  min={-1}
                  max={1}
                  step={0.01}
                  value={color?.shadows ?? 0}
                  origin={0}
                  display={(color?.shadows ?? 0).toFixed(2)}
                  disabled={!colorEnabled}
                  onChange={handleShadowsChange}
                />
                <InspectorSliderRow
                  label={t(
                    "pass3_22.timeline.inspector.clipAdjustments.highlights"
                  )}
                  min={-1}
                  max={1}
                  step={0.01}
                  value={color?.highlights ?? 0}
                  origin={0}
                  display={(color?.highlights ?? 0).toFixed(2)}
                  disabled={!colorEnabled}
                  onChange={handleHighlightsChange}
                />
              </FlexColumn>
            </CollapsibleSection>
          </>
        )}

        {effectControls && isSounding && (
          <ClipAudioEffects
            clip={clip}
            renderAudioEditorDialog={renderAudioEditorDialog}
          />
        )}

        {effectControls && !isSounding && (
          <>
            <ClipEffectsList clip={clip} />
            {renderMaskMatte?.(clip)}
          </>
        )}
      </>
    );
  }
);

ClipAdjustments.displayName = "ClipAdjustments";
