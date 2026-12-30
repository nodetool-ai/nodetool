/** @jsxImportSource @emotion/react */
/**
 * ProjectSettingsDialog — sequence-level canvas, frame-rate and tempo settings.
 *
 * Like the project settings in a video editor: pick a canvas resolution
 * (preset or custom width/height) and a frame rate. Both feed the live preview
 * compositor and the offline export, which read `width`/`height`/`fps` from the
 * {@link TimelineStore}. Applying persists via {@link useTimelineProjectSettings}.
 *
 * Tempo takes a different route: `width`/`height`/`fps` are top-level columns
 * this dialog PATCHes, while `tempo` rides in the document slice the autosave
 * hook already carries, so applying it is one `setTempo` call on the store.
 */
import React, { memo, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";

import { resolveTempo } from "@nodetool-ai/timeline";

import {
  Caption,
  Dialog,
  FlexColumn,
  FlexRow,
  FormSection,
  SelectField,
  NumberField,
  SPACING
} from "../../../components/ui_primitives";
import type { SelectOption } from "../../../components/ui_primitives";
import { useTimelineStore } from "../TimelineStore";
import { useTimelineProjectSettings } from "../hooks/useTimelineProjectSettings";
import "./ProjectSettingsDialog.css";

// ── Constants ────────────────────────────────────────────────────────────────

const MIN_DIM = 16;
const MAX_DIM = 7680;
const MIN_FPS = 1;
const MAX_FPS = 240;

const MIN_BPM = 20;
const MAX_BPM = 300;
const MIN_BEATS_PER_BAR = 1;
const MAX_BEATS_PER_BAR = 16;

const BEAT_UNITS = [2, 4, 8, 16] as const;
const BEAT_UNIT_OPTIONS: readonly SelectOption[] = BEAT_UNITS.map((unit) => ({
  value: String(unit),
  label: `/ ${unit}`
}));

const CUSTOM = "custom";

interface ResolutionPreset {
  value: string;
  label: string;
  width: number;
  height: number;
}

const RESOLUTION_PRESETS: readonly ResolutionPreset[] = [
  { value: "1920x1080", label: "1080p — 1920 × 1080 (16:9)", width: 1920, height: 1080 },
  { value: "1280x720", label: "720p — 1280 × 720 (16:9)", width: 1280, height: 720 },
  { value: "3840x2160", label: "4K UHD — 3840 × 2160 (16:9)", width: 3840, height: 2160 },
  { value: "1080x1920", label: "Vertical — 1080 × 1920 (9:16)", width: 1080, height: 1920 },
  { value: "1080x1080", label: "Square — 1080 × 1080 (1:1)", width: 1080, height: 1080 },
  { value: "1080x1350", label: "Portrait — 1080 × 1350 (4:5)", width: 1080, height: 1350 }
];

const RESOLUTION_OPTIONS: readonly SelectOption[] = [
  ...RESOLUTION_PRESETS.map((p) => ({ value: p.value, label: p.label })),
  { value: CUSTOM, label: "Custom…" }
];

const FPS_PRESETS = [24, 25, 30, 50, 60] as const;
const FPS_OPTIONS: readonly SelectOption[] = [
  ...FPS_PRESETS.map((f) => ({ value: String(f), label: `${f} fps` })),
  { value: CUSTOM, label: "Custom…" }
];

// ── Helpers ──────────────────────────────────────────────────────────────────

const presetValueFor = (width: number, height: number): string =>
  RESOLUTION_PRESETS.find((p) => p.width === width && p.height === height)
    ?.value ?? CUSTOM;

const isValidDim = (n: number): boolean =>
  Number.isInteger(n) && n >= MIN_DIM && n <= MAX_DIM;

const isValidFps = (n: number): boolean =>
  Number.isInteger(n) && n >= MIN_FPS && n <= MAX_FPS;

const isValidBpm = (n: number): boolean =>
  Number.isFinite(n) && n >= MIN_BPM && n <= MAX_BPM;

const isValidBeatsPerBar = (n: number): boolean =>
  Number.isInteger(n) && n >= MIN_BEATS_PER_BAR && n <= MAX_BEATS_PER_BAR;

const isValidOffset = (n: number): boolean => Number.isFinite(n) && n >= 0;

// ── Component ──────────────────────────────────────────────────────────────────

interface ProjectSettingsDialogProps {
  open: boolean;
  onClose: () => void;
}

const ProjectSettingsDialogInternal: React.FC<ProjectSettingsDialogProps> = ({
  open,
  onClose
}) => {
  const { t } = useTranslation();
  const { fps, width, height } = useTimelineStore(
    useShallow((s) => ({ fps: s.fps, width: s.width, height: s.height }))
  );
  const tempo = useTimelineStore((s) => resolveTempo(s));
  const setTempo = useTimelineStore((s) => s.setTempo);
  const midiClipCount = useTimelineStore(
    (s) => s.clips.filter((c) => c.mediaType === "midi").length
  );
  const { save, isSaving } = useTimelineProjectSettings();

  // Local draft as strings so partially-typed input doesn't fight the parser.
  const [widthText, setWidthText] = useState(String(width));
  const [heightText, setHeightText] = useState(String(height));
  const [fpsText, setFpsText] = useState(String(fps));
  const [bpmText, setBpmText] = useState(String(tempo.bpm));
  const [beatsPerBarText, setBeatsPerBarText] = useState(
    String(tempo.timeSignature.beatsPerBar)
  );
  const [beatUnit, setBeatUnit] = useState(
    String(tempo.timeSignature.beatUnit)
  );
  const [offsetText, setOffsetText] = useState(String(tempo.offsetMs));

  // Re-seed the draft from the store each time the dialog opens. Store
  // changes while it is open (a failed save's rollback) keep the typed draft.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setWidthText(String(width));
      setHeightText(String(height));
      setFpsText(String(fps));
      setBpmText(String(tempo.bpm));
      setBeatsPerBarText(String(tempo.timeSignature.beatsPerBar));
      setBeatUnit(String(tempo.timeSignature.beatUnit));
      setOffsetText(String(tempo.offsetMs));
    }
  }

  const widthNum = Number(widthText);
  const heightNum = Number(heightText);
  const fpsNum = Number(fpsText);

  const bpmNum = Number(bpmText);
  const beatsPerBarNum = Number(beatsPerBarText);
  const beatUnitNum = Number(beatUnit);
  const offsetNum = Number(offsetText);

  const widthValid = isValidDim(widthNum);
  const heightValid = isValidDim(heightNum);
  const fpsValid = isValidFps(fpsNum);
  const bpmValid = isValidBpm(bpmNum);
  const beatsPerBarValid = isValidBeatsPerBar(beatsPerBarNum);
  const offsetValid = isValidOffset(offsetNum);
  const tempoValid = bpmValid && beatsPerBarValid && offsetValid;
  const allValid = widthValid && heightValid && fpsValid && tempoValid;

  const resolutionPreset = useMemo(
    () =>
      widthValid && heightValid
        ? presetValueFor(widthNum, heightNum)
        : CUSTOM,
    [widthValid, heightValid, widthNum, heightNum]
  );

  const fpsPreset = useMemo(
    () => (fpsValid && (FPS_PRESETS as readonly number[]).includes(fpsNum) ? String(fpsNum) : CUSTOM),
    [fpsValid, fpsNum]
  );

  const handleResolutionPreset = (value: string) => {
    const preset = RESOLUTION_PRESETS.find((p) => p.value === value);
    if (preset) {
      setWidthText(String(preset.width));
      setHeightText(String(preset.height));
    }
  };

  const handleFpsPreset = (value: string) => {
    if (value !== CUSTOM) setFpsText(value);
  };

  const canvasDirty =
    widthNum !== width || heightNum !== height || fpsNum !== fps;
  const tempoDirty =
    bpmNum !== tempo.bpm ||
    beatsPerBarNum !== tempo.timeSignature.beatsPerBar ||
    beatUnitNum !== tempo.timeSignature.beatUnit ||
    offsetNum !== tempo.offsetMs;
  const dirty = allValid && (canvasDirty || tempoDirty);

  const handleApply = async () => {
    if (!allValid) return;
    // A failed canvas save keeps the dialog open; the hook reports the error
    // and puts the previous canvas back.
    if (canvasDirty) {
      const saved = await save({
        width: widthNum,
        height: heightNum,
        fps: fpsNum
      });
      if (!saved) return;
    }
    if (tempoDirty) {
      setTempo({
        bpm: bpmNum,
        offsetMs: offsetNum,
        timeSignature: {
          beatsPerBar: beatsPerBarNum,
          beatUnit: beatUnitNum
        }
      });
    }
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={() => onClose()}
      title={t("i18n-next3.timeline.projectSettings.title")}
      onConfirm={() => void handleApply()}
      confirmText={t("i18n-next3.timeline.projectSettings.apply")}
      isLoading={isSaving}
      confirmDisabled={!allValid || !dirty || isSaving}
      maxWidth="xs"
      fullWidth
    >
      <FlexColumn gap={SPACING.xl}>
        {/* ── Canvas size ─────────────────────────────────────────── */}
        <FormSection label={t("i18n-next3.timeline.projectSettings.canvasSize")}>
          {/* Label hidden — the section header names it; an outlined variant
              keeps it consistent with the Width/Height fields below. */}
          <SelectField
            label={t("i18n-next3.timeline.projectSettings.canvasPreset")}
            hideLabel
            variant="outlined"
            value={resolutionPreset}
            onChange={handleResolutionPreset}
            options={RESOLUTION_OPTIONS.map((option) => ({ ...option, label: option.value === CUSTOM ? t("i18n-next3.timeline.projectSettings.custom") : t(`i18n-next3.timeline.projectSettings.resolutions.${option.value}`) }))}
            size="small"
          />
          <FlexRow gap={SPACING.lg} align="flex-start">
            <NumberField
              label={t("i18n-next3.timeline.projectSettings.width")}
              size="small"
              value={widthText}
              onChange={(e) => setWidthText(e.target.value)}
              errorMessage={
                widthText !== "" && !widthValid
                  ? `${MIN_DIM}–${MAX_DIM}`
                  : undefined
              }
              min={MIN_DIM}
              max={MAX_DIM}
              step={2}
              className="nt-web-project-settings-dialog-32e8e4-sx-1"
            />
            <NumberField
              label={t("i18n-next3.timeline.projectSettings.height")}
              size="small"
              value={heightText}
              onChange={(e) => setHeightText(e.target.value)}
              errorMessage={
                heightText !== "" && !heightValid
                  ? `${MIN_DIM}–${MAX_DIM}`
                  : undefined
              }
              min={MIN_DIM}
              max={MAX_DIM}
              step={2}
              className="nt-web-project-settings-dialog-32e8e4-sx-1"
            />
          </FlexRow>
        </FormSection>

        {/* ── Frame rate ──────────────────────────────────────────── */}
        <FormSection label={t("i18n-next3.timeline.projectSettings.frameRate")}>
          <FlexRow gap={SPACING.lg} align="flex-start">
            <FlexColumn className="nt-web-project-settings-dialog-32e8e4-sx-2">
              <SelectField
                label={t("i18n-next3.timeline.projectSettings.frameRatePreset")}
                hideLabel
                variant="outlined"
                value={fpsPreset}
                onChange={handleFpsPreset}
                options={FPS_OPTIONS.map((option) => ({ ...option, label: option.value === CUSTOM ? t("i18n-next3.timeline.projectSettings.custom") : option.label }))}
                size="small"
              />
            </FlexColumn>
            <NumberField
              label="FPS"
              size="small"
              value={fpsText}
              onChange={(e) => setFpsText(e.target.value)}
              errorMessage={
                fpsText !== "" && !fpsValid
                  ? `${MIN_FPS}–${MAX_FPS}`
                  : undefined
              }
              min={MIN_FPS}
              max={MAX_FPS}
              step={1}
              className="nt-web-project-settings-dialog-32e8e4-sx-1"
            />
          </FlexRow>
        </FormSection>

        {/* ── Tempo ───────────────────────────────────────────────── */}
        <FormSection label={t("i18n-next3.timeline.projectSettings.tempo")}>
          <FlexRow gap={SPACING.lg} align="flex-start">
            <NumberField
              label="BPM"
              size="small"
              value={bpmText}
              onChange={(e) => setBpmText(e.target.value)}
              errorMessage={
                bpmText !== "" && !bpmValid ? `${MIN_BPM}–${MAX_BPM}` : undefined
              }
              min={MIN_BPM}
              max={MAX_BPM}
              step={1}
              className="nt-web-project-settings-dialog-32e8e4-sx-1"
            />
            <NumberField
              label={t("i18n-next3.timeline.projectSettings.beatsPerBar")}
              size="small"
              value={beatsPerBarText}
              onChange={(e) => setBeatsPerBarText(e.target.value)}
              errorMessage={
                beatsPerBarText !== "" && !beatsPerBarValid
                  ? `${MIN_BEATS_PER_BAR}–${MAX_BEATS_PER_BAR}`
                  : undefined
              }
              min={MIN_BEATS_PER_BAR}
              max={MAX_BEATS_PER_BAR}
              step={1}
              className="nt-web-project-settings-dialog-32e8e4-sx-1"
            />
            <FlexColumn className="nt-web-project-settings-dialog-32e8e4-sx-1">
              <SelectField
                label={t("i18n-next3.timeline.projectSettings.beatUnit")}
                variant="outlined"
                value={beatUnit}
                onChange={setBeatUnit}
                options={BEAT_UNIT_OPTIONS}
                size="small"
              />
            </FlexColumn>
          </FlexRow>
          <NumberField
            label={t("i18n-next3.timeline.projectSettings.beatOneAt")}
            size="small"
            value={offsetText}
            onChange={(e) => setOffsetText(e.target.value)}
            errorMessage={
              offsetText !== "" && !offsetValid ? t("i18n-next3.timeline.projectSettings.zeroOrMore") : undefined
            }
            min={0}
            step={1}
            fullWidth={false}
            className="nt-web-project-settings-dialog-32e8e4-sx-3"
          />
          {midiClipCount > 0 && (
            <Caption color="secondary">
              {t("i18n-next3.timeline.projectSettings.midiNote", { count: midiClipCount })}
            </Caption>
          )}
        </FormSection>

        <Caption color="secondary">
          {t("i18n-next3.timeline.projectSettings.canvasHelp")}
        </Caption>
      </FlexColumn>
    </Dialog>
  );
};

export const ProjectSettingsDialog = memo(ProjectSettingsDialogInternal);
ProjectSettingsDialog.displayName = "ProjectSettingsDialog";

export default ProjectSettingsDialog;
