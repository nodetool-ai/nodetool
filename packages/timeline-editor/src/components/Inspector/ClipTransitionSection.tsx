/**
 * Transition section: the incoming cut this clip owns (D5).
 *
 * `transitionIn` sits on the incoming clip and the scene model resolves the
 * outgoing partner from it, so one clip's inspector is the whole control
 * surface for a cut. "Auto" is the absent field — an overlap cross-fades by
 * itself — and "None" is a zero-length cross-fade, which is a hard cut even
 * where the clips overlap.
 */

import React, { memo, useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { CompareArrowsOutlinedIcon } from "@nodetool-ai/ui/icons";
import type { ClipTransition, TimelineClip } from "@nodetool-ai/timeline";

import {
  useTimelineStore,
  useTimelineStoreApi
} from "../../stores/TimelineStore.js";
import { runAsOneUndoEntry } from "../../stores/useTimelineHistoryBatch.js";
import { Caption, CollapsibleSection, FlexColumn } from "@nodetool-ai/ui";
import { SPACING } from "@nodetool-ai/ui/tokens";
import { TimelineBatchedColorInput as BatchedColorInput } from "./TimelineBatchedColorInput.js";
import { usePersistedFold } from "./usePersistedFold.js";
import {
  INSPECTOR_SECTION_BODY_CLASS,
  InspectorDivider,
  InspectorPillInput,
  InspectorRow,
  InspectorSectionTitle,
  InspectorSelect,
  InspectorSliderRow
} from "./InspectorPrimitives.js";
import { parseSeconds } from "./InspectorPrimitives.helpers.js";
import { DIRECTION_OPTIONS, EasingField } from "./InspectorMotionFields.js";

/** "auto" is no `transitionIn`; "none" is a zero-length cross-fade. */
type TransitionMode =
  | "auto"
  | "none"
  | "crossfade"
  | "dipToColor"
  | "wipe"
  | "push"
  | "slide"
  | "zoom";

const TRANSITION_MODE_VALUES: readonly TransitionMode[] = [
  "auto",
  "none",
  "crossfade",
  "dipToColor",
  "wipe",
  "push",
  "slide",
  "zoom"
];

const transitionModes = (t: ReturnType<typeof useTranslation>["t"]) =>
  [
    { value: "auto", label: t("pass3_27.clipTransition.modes.auto") },
    { value: "none", label: t("pass3_27.clipTransition.modes.none") },
    { value: "crossfade", label: t("pass3_27.clipTransition.modes.crossfade") },
    {
      value: "dipToColor",
      label: t("pass3_27.clipTransition.modes.dipToColor")
    },
    { value: "wipe", label: t("pass3_27.clipTransition.modes.wipe") },
    { value: "push", label: t("pass3_27.clipTransition.modes.push") },
    { value: "slide", label: t("pass3_27.clipTransition.modes.slide") },
    { value: "zoom", label: t("pass3_27.clipTransition.modes.zoom") }
  ] as const;

const DEFAULT_DURATION_MS = 500;
const SCRUB_SECONDS = { step: 0.02, min: 0 };

function modeOf(transition: ClipTransition | undefined): TransitionMode {
  if (!transition) return "auto";
  if (transition.durationMs <= 0) return "none";
  return TRANSITION_MODE_VALUES.includes(transition.type as TransitionMode)
    ? (transition.type as TransitionMode)
    : "crossfade";
}

/** A transition of `mode`, carrying over what the previous one already set. */
function buildTransition(
  mode: TransitionMode,
  previous: ClipTransition | undefined
): ClipTransition | undefined {
  if (mode === "auto") return undefined;
  if (mode === "none") return { type: "crossfade", durationMs: 0 };
  const durationMs =
    previous && previous.durationMs > 0
      ? previous.durationMs
      : DEFAULT_DURATION_MS;
  const easing = previous?.easing;
  switch (mode) {
    case "crossfade":
      return { type: "crossfade", durationMs, easing };
    case "dipToColor":
      return {
        type: "dipToColor",
        durationMs,
        color: readString(previous, "color") ?? "#000000",
        easing
      };
    case "wipe":
      return {
        type: "wipe",
        durationMs,
        direction: readString(previous, "direction") ?? "left",
        softness: readNumber(previous, "softness") ?? 0.1,
        easing
      };
    case "push":
      return {
        type: "push",
        durationMs,
        direction: readString(previous, "direction") ?? "left",
        easing
      };
    case "slide":
      return {
        type: "slide",
        durationMs,
        direction: readString(previous, "direction") ?? "left",
        easing
      };
    case "zoom":
      return { type: "zoom", durationMs, easing };
  }
}

// A transition is a union whose members carry different fields, so reading one
// that only some types have goes through a checked accessor rather than a cast.
function readString(
  transition: ClipTransition | undefined,
  key: string
): string | undefined {
  const value = (transition as Record<string, unknown> | undefined)?.[key];
  return typeof value === "string" ? value : undefined;
}
function readNumber(
  transition: ClipTransition | undefined,
  key: string
): number | undefined {
  const value = (transition as Record<string, unknown> | undefined)?.[key];
  return typeof value === "number" ? value : undefined;
}

export interface ClipTransitionSectionProps {
  clip: TimelineClip;
}

export const ClipTransitionSection: React.FC<ClipTransitionSectionProps> = memo(
  ({ clip }) => {
    const { t } = useTranslation();
    const patchClip = useTimelineStore((s) => s.patchClip);
    const setTransitionDuration = useTimelineStore(
      (s) => s.setTransitionDuration
    );
    const removeTransition = useTimelineStore((s) => s.removeTransition);
    const trackLocked = useTimelineStore(
      (s) => s.tracks.find((track) => track.id === clip.trackId)?.locked ?? false
    );
    const storeApi = useTimelineStoreApi();
    const [open, setOpen] = usePersistedFold("transition");
    const locked = !!clip.locked || trackLocked;

    // Same latest-clip ref ClipAdjustments uses: the handlers stay
    // referentially stable so one row's edit does not re-render the rest.
    const clipRef = useRef(clip);
    clipRef.current = clip;
    const lockedRef = useRef(locked);
    lockedRef.current = locked;

    // Length changes go through the store's cut actions, which cap the
    // transition and grow the previous clip under it.
    const handleModeChange = useCallback(
      (value: string) => {
        if (lockedRef.current) return;
        const { id, transitionIn } = clipRef.current;
        const mode = value as TransitionMode;
        if (mode === "auto") {
          removeTransition(id);
          return;
        }
        const next = buildTransition(mode, transitionIn);
        if (!next) return;
        runAsOneUndoEntry(storeApi, () => {
          patchClip(id, { transitionIn: next });
          setTransitionDuration(id, next.durationMs);
        });
      },
      [patchClip, removeTransition, setTransitionDuration, storeApi]
    );

    const handleDurationCommit = useCallback(
      (raw: string) => {
        const ms = parseSeconds(raw);
        if (lockedRef.current || ms == null || !clipRef.current.transitionIn) {
          return;
        }
        setTransitionDuration(clipRef.current.id, Math.max(0, ms));
      },
      [setTransitionDuration]
    );

    const patchField = useCallback(
      (patch: Record<string, unknown>) => {
        const current = clipRef.current.transitionIn;
        if (lockedRef.current || !current) return;
        patchClip(clipRef.current.id, {
          transitionIn: { ...current, ...patch } as ClipTransition
        });
      },
      [patchClip]
    );

    const handleEasingChange = useCallback(
      (easing: string | undefined) => patchField({ easing }),
      [patchField]
    );

    const transition = clip.transitionIn;
    const mode = modeOf(transition);
    const durationMs =
      transition && transition.durationMs > 0
        ? transition.durationMs
        : DEFAULT_DURATION_MS;
    const configurable = mode !== "auto" && mode !== "none";
    const hasDirection = mode === "wipe" || mode === "push" || mode === "slide";
    const modeHint = t(`pass3_27.clipTransition.hints.${mode}`);

    return (
      <>
        <InspectorDivider />
        <CollapsibleSection
          title={
            <InspectorSectionTitle
              title={t("pass3_27.clipTransition.title")}
              icon={<CompareArrowsOutlinedIcon />}
            />
          }
          open={open}
          onToggle={setOpen}
          unmountOnExit
        >
          <FlexColumn
            gap={SPACING.xs}
            className={INSPECTOR_SECTION_BODY_CLASS}
          >
            <InspectorRow label={t("pass3_27.clipTransition.type")}>
              <InspectorSelect
                label={t("pass3_27.clipTransition.typeAria")}
                value={mode}
                options={transitionModes(t)}
                onChange={handleModeChange}
                disabled={locked}
              />
            </InspectorRow>

            {configurable && (
              <InspectorRow label={t("pass3_27.clipTransition.duration")}>
                <InspectorPillInput
                  value={(durationMs / 1000).toFixed(2)}
                  unit="s"
                  scrub={SCRUB_SECONDS}
                  onCommit={handleDurationCommit}
                  disabled={locked}
                  ariaLabel={t("pass3_27.clipTransition.durationAria")}
                />
              </InspectorRow>
            )}

            {mode === "dipToColor" && (
              <InspectorRow label={t("pass3_27.clipTransition.color")}>
                <BatchedColorInput
                  value={readString(transition, "color") ?? "#000000"}
                  onChange={(color) => patchField({ color })}
                  disabled={locked}
                  ariaLabel={t("pass3_27.clipTransition.colorAria")}
                />
              </InspectorRow>
            )}

            {hasDirection && (
              <InspectorRow label={t("pass3_27.clipTransition.direction")}>
                <InspectorSelect
                  label={t("pass3_27.clipTransition.directionAria")}
                  value={readString(transition, "direction") ?? "left"}
                  options={DIRECTION_OPTIONS}
                  onChange={(direction) => patchField({ direction })}
                  disabled={locked}
                />
              </InspectorRow>
            )}

            {mode === "wipe" && (
              <InspectorSliderRow
                label={t("pass3_27.clipTransition.softness")}
                min={0}
                max={1}
                step={0.01}
                value={readNumber(transition, "softness") ?? 0}
                display={(readNumber(transition, "softness") ?? 0).toFixed(2)}
                onChange={(softness) => patchField({ softness })}
                disabled={locked}
                origin={0}
              />
            )}

            {configurable && (
              <EasingField
                value={transition?.easing}
                ariaLabel={t("pass3_27.clipTransition.easingAria")}
                onChange={handleEasingChange}
              />
            )}

            <Caption color="muted">
              {clip.locked
                ? t("pass3_27.clipTransition.unlockClip")
                : trackLocked
                  ? t("pass3_27.clipTransition.unlockTrack")
                  : modeHint}
            </Caption>
          </FlexColumn>
        </CollapsibleSection>
      </>
    );
  }
);

ClipTransitionSection.displayName = "ClipTransitionSection";
