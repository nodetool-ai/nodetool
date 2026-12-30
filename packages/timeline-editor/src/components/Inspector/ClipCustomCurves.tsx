/**
 * Curve list for a `preset: "custom"` animation (D2).
 *
 * A first-class keyframe animation is `custom.curves` written directly, with
 * no code behind it — so this is a list of curves, each a table of
 * `{t, value, easing}` rows, and deliberately not a graph editor (a non-goal
 * of the motion-graphics plan). `t` is normalized 0..1 over the animation's own
 * window; `value` is in the channel's units.
 *
 * A curve baked from JavaScript is read-only here: editing the keyframes would
 * silently disagree with the code that produced them, so the editor says where
 * the motion came from and leaves it alone (I4).
 */

import React, { memo, useCallback, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { AddOutlinedIcon } from "@nodetool-ai/ui/icons";
import {
  ANIMATED_PROPERTIES,
  normalizeCustomCurves,
  parseEasing,
  type CustomClipAnimation
} from "@nodetool-ai/timeline";

import {
  AlertBanner,
  Caption,
  DeleteButton,
  EditorButton,
  FlexColumn,
  FlexRow,
  Text
} from "@nodetool-ai/ui";
import { SPACING } from "@nodetool-ai/ui/tokens";
import {
  INSPECTOR_ROW_BUTTON_CLASS,
  InspectorPillInput,
  InspectorRow,
  InspectorSelect,
  InspectorStaticValue
} from "./InspectorPrimitives.js";
import { EASING_HINT } from "./InspectorMotionFields.js";

type CustomCurve = CustomClipAnimation["curves"][number];
type CustomKeyframe = CustomCurve["keyframes"][number];

const DEFAULT_KEYFRAMES: CustomKeyframe[] = [
  { t: 0, value: 0 },
  { t: 1, value: 1 }
];

/** A fresh `custom` payload: one opacity ramp, which is the common case. */
export function makeCustomAnimation(): CustomClipAnimation {
  return { curves: [{ property: "opacity", keyframes: DEFAULT_KEYFRAMES }] };
}

const EMPTY_CURVES: CustomCurve[] = [];

const SCRUB_T = { step: 0.01, min: 0, max: 1 };
const SCRUB_VALUE = { step: 0.01 };

interface KeyframeRowProps {
  keyframe: CustomKeyframe;
  curveIndex: number;
  keyIndex: number;
  /** Label stem shared by this row's three inputs and its delete button. */
  name: string;
  /**
   * True when the animation is `timeBase: "source"` — `sourceMs` is the
   * curve's stored truth then (see `isSourceAnchoredAnimation`), so the row
   * shows it instead of the clip-normalized `t`. Read-only here; editing a
   * source-anchored keyframe's placement is a follow-up op.
   */
  sourceAnchored: boolean;
  /** False for a curve's only keyframe: a curve needs at least one. */
  canRemove: boolean;
  onPatch: (
    curveIndex: number,
    keyIndex: number,
    patch: Partial<CustomKeyframe>
  ) => void;
  onRemove: (curveIndex: number, keyIndex: number) => void;
}

/**
 * One keyframe's time / value / easing inputs. Bound to its own indices so
 * scrubbing one row leaves every other row's props identical.
 */
const KeyframeRow: React.FC<KeyframeRowProps> = memo(
  ({
    keyframe,
    curveIndex,
    keyIndex,
    name,
    sourceAnchored,
    canRemove,
    onPatch,
    onRemove
  }) => {
    const { t } = useTranslation();
    const handleTimeCommit = useCallback(
      (raw: string) => {
        const tVal = Number(raw);
        if (!Number.isFinite(tVal)) return;
        onPatch(curveIndex, keyIndex, { t: Math.min(1, Math.max(0, tVal)) });
      },
      [curveIndex, keyIndex, onPatch]
    );
    const handleValueCommit = useCallback(
      (raw: string) => {
        const value = Number(raw);
        if (!Number.isFinite(value)) return;
        onPatch(curveIndex, keyIndex, { value });
      },
      [curveIndex, keyIndex, onPatch]
    );
    const handleEasingCommit = useCallback(
      (raw: string) => {
        const easing = raw.trim();
        onPatch(curveIndex, keyIndex, {
          easing: easing === "" ? undefined : easing
        });
      },
      [curveIndex, keyIndex, onPatch]
    );
    const handleRemove = useCallback(
      () => onRemove(curveIndex, keyIndex),
      [curveIndex, keyIndex, onRemove]
    );

    const easingUnparseable =
      keyframe.easing !== undefined &&
      keyframe.easing !== "" &&
      parseEasing(keyframe.easing) === null;

    return (
      <FlexColumn gap={SPACING.micro}>
        <FlexRow align="center" gap={SPACING.micro}>
          {sourceAnchored ? (
            <InspectorStaticValue
              value={`${Math.round(keyframe.sourceMs ?? 0)}ms`}
            />
          ) : (
            <InspectorPillInput
              value={keyframe.t.toFixed(2)}
              minWidth={52}
              scrub={SCRUB_T}
              onCommit={handleTimeCommit}
              ariaLabel={t("pass3_24.timeline.customCurves.keyframeTime", {
                name
              })}
            />
          )}
          <InspectorPillInput
            value={String(keyframe.value)}
            minWidth={64}
            scrub={SCRUB_VALUE}
            onCommit={handleValueCommit}
            ariaLabel={t("pass3_24.timeline.customCurves.keyframeValue", {
              name
            })}
          />
          <InspectorPillInput
            value={keyframe.easing ?? ""}
            placeholder={t("pass3_24.timeline.customCurves.linearPlaceholder")}
            allowEmpty
            minWidth={96}
            onCommit={handleEasingCommit}
            ariaLabel={t("pass3_24.timeline.customCurves.keyframeEasing", {
              name
            })}
          />
          <DeleteButton
            onClick={handleRemove}
            disabled={!canRemove}
            tooltip={t("pass3_24.timeline.customCurves.deleteKeyframe", {
              name
            })}
            ariaLabel={t("pass3_24.timeline.customCurves.deleteKeyframe", {
              name
            })}
            iconVariant="clear"
            className={INSPECTOR_ROW_BUTTON_CLASS}
          />
        </FlexRow>
        {easingUnparseable && (
          <Caption color="muted">
            {t("pass3_24.timeline.customCurves.unparseableEasingHint")}
          </Caption>
        )}
      </FlexColumn>
    );
  }
);
KeyframeRow.displayName = "KeyframeRow";

interface CurveEditorProps {
  curve: CustomCurve;
  curveIndex: number;
  labelPrefix: string;
  sourceAnchored: boolean;
  onPatchCurve: (index: number, patch: Partial<CustomCurve>) => void;
  onRemoveCurve: (index: number) => void;
  onAddKeyframe: (curveIndex: number) => void;
  onPatchKeyframe: (
    curveIndex: number,
    keyIndex: number,
    patch: Partial<CustomKeyframe>
  ) => void;
  onRemoveKeyframe: (curveIndex: number, keyIndex: number) => void;
}

const CurveEditor: React.FC<CurveEditorProps> = memo(
  ({
    curve,
    curveIndex,
    labelPrefix,
    sourceAnchored,
    onPatchCurve,
    onRemoveCurve,
    onAddKeyframe,
    onPatchKeyframe,
    onRemoveKeyframe
  }) => {
    const { t } = useTranslation();
    const curveLabel = t("pass3_24.timeline.customCurves.curveLabel", {
      prefix: labelPrefix,
      index: curveIndex + 1
    });
    const handleRemove = useCallback(
      () => onRemoveCurve(curveIndex),
      [curveIndex, onRemoveCurve]
    );
    const handlePropertyChange = useCallback(
      (property: string) =>
        onPatchCurve(curveIndex, {
          property: property as CustomCurve["property"]
        }),
      [curveIndex, onPatchCurve]
    );
    const handleAddKeyframe = useCallback(
      () => onAddKeyframe(curveIndex),
      [curveIndex, onAddKeyframe]
    );

    return (
      <FlexColumn gap={SPACING.xs}>
        <FlexRow align="center" justify="space-between" gap={SPACING.md}>
          <Text size="small">
            {t("pass3_24.timeline.customCurves.curveTitle", {
              index: curveIndex + 1
            })}
          </Text>
          <DeleteButton
            onClick={handleRemove}
            tooltip={t("pass3_24.timeline.customCurves.deleteCurve", {
              name: curveLabel
            })}
            ariaLabel={t("pass3_24.timeline.customCurves.deleteCurve", {
              name: curveLabel
            })}
            iconVariant="clear"
            className={INSPECTOR_ROW_BUTTON_CLASS}
          />
        </FlexRow>
        <InspectorRow label={t("pass3_24.timeline.customCurves.property")}>
          <InspectorSelect
            label={t("pass3_24.timeline.customCurves.curveProperty", {
              name: curveLabel
            })}
            value={curve.property}
            options={ANIMATED_PROPERTIES.map((property) => ({
              value: property,
              label: t(`pass3_24.timeline.customCurves.properties.${property}`)
            }))}
            onChange={handlePropertyChange}
            grow
          />
        </InspectorRow>
        {curve.keyframes.map((keyframe, keyIndex) => (
          <KeyframeRow
            key={keyIndex}
            keyframe={keyframe}
            curveIndex={curveIndex}
            keyIndex={keyIndex}
            name={t("pass3_24.timeline.customCurves.keyframeLabel", {
              name: curveLabel,
              index: keyIndex + 1
            })}
            sourceAnchored={sourceAnchored}
            canRemove={curve.keyframes.length > 1}
            onPatch={onPatchKeyframe}
            onRemove={onRemoveKeyframe}
          />
        ))}
        <EditorButton
          size="small"
          variant="text"
          startIcon={<AddOutlinedIcon />}
          onClick={handleAddKeyframe}
        >
          {t("pass3_24.timeline.customCurves.addKeyframeToCurve", {
            index: curveIndex + 1
          })}
        </EditorButton>
      </FlexColumn>
    );
  }
);
CurveEditor.displayName = "CurveEditor";

export interface ClipCustomCurvesProps {
  /** The animation's `custom` payload, absent until the first curve. */
  custom: CustomClipAnimation | undefined;
  /** Distinguishes this animation's controls from the others on the panel. */
  labelPrefix: string;
  /**
   * True for a `timeBase: "source"` animation — `isSourceAnchoredAnimation`
   * on the full `ClipAnimation` (this component only sees `custom`, so the
   * caller computes it).
   */
  sourceAnchored: boolean;
  onChange: (next: CustomClipAnimation) => void;
}

export const ClipCustomCurves: React.FC<ClipCustomCurvesProps> = memo(
  ({ custom, labelPrefix, sourceAnchored, onChange }) => {
    const { t } = useTranslation();
    const curves = custom?.curves ?? EMPTY_CURVES;
    const bakedFromCode = custom?.code !== undefined;
    const bakedFrom = custom?.bakedFrom;

    // Latest-payload ref, the pattern the rest of the inspector uses: the
    // handlers below merge onto the current curves without taking a new
    // identity every time one of them changes.
    const customRef = useRef(custom);
    customRef.current = custom;
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;

    const setCurves = useCallback((next: CustomCurve[]) => {
      onChangeRef.current({ ...customRef.current, curves: next });
    }, []);

    const patchCurve = useCallback(
      (index: number, patch: Partial<CustomCurve>) => {
        setCurves(
          (customRef.current?.curves ?? []).map((curve, i) =>
            i === index ? { ...curve, ...patch } : curve
          )
        );
      },
      [setCurves]
    );

    const patchKeyframe = useCallback(
      (curveIndex: number, keyIndex: number, patch: Partial<CustomKeyframe>) => {
        const curve = customRef.current?.curves[curveIndex];
        if (!curve) return;
        patchCurve(curveIndex, {
          keyframes: curve.keyframes.map((keyframe, i) =>
            i === keyIndex ? { ...keyframe, ...patch } : keyframe
          )
        });
      },
      [patchCurve]
    );

    const nextProperty = ANIMATED_PROPERTIES.find(
      (property) => !curves.some((curve) => curve.property === property)
    );
    const curvesError = useMemo(() => {
      if (curves.length === 0) return null;
      const result = normalizeCustomCurves(curves, custom?.timeBase);
      return result.ok ? null : result.error;
    }, [curves, custom?.timeBase]);

    const addCurve = useCallback(() => {
      const current = customRef.current?.curves ?? [];
      const property = ANIMATED_PROPERTIES.find(
        (candidate) => !current.some((curve) => curve.property === candidate)
      );
      if (!property) return;
      setCurves([...current, { property, keyframes: DEFAULT_KEYFRAMES }]);
    }, [setCurves]);

    const removeCurve = useCallback(
      (index: number) => {
        setCurves(
          (customRef.current?.curves ?? []).filter((_, i) => i !== index)
        );
      },
      [setCurves]
    );

    const addKeyframe = useCallback(
      (curveIndex: number) => {
        const curve = customRef.current?.curves[curveIndex];
        if (!curve) return;
        const last = curve.keyframes[curve.keyframes.length - 1];
        patchCurve(curveIndex, {
          keyframes: [
            ...curve.keyframes,
            { t: Math.min(1, (last?.t ?? 0) + 0.1), value: last?.value ?? 0 }
          ]
        });
      },
      [patchCurve]
    );

    const removeKeyframe = useCallback(
      (curveIndex: number, keyIndex: number) => {
        const curve = customRef.current?.curves[curveIndex];
        if (!curve || curve.keyframes.length <= 1) return;
        patchCurve(curveIndex, {
          keyframes: curve.keyframes.filter((_, i) => i !== keyIndex)
        });
      },
      [patchCurve]
    );

    if (bakedFromCode) {
      return (
        <Caption color="muted">
          {t("pass3_24.timeline.customCurves.bakedFromJavaScript", {
            date: custom?.bakedAt
              ? t("pass3_24.timeline.customCurves.bakedOn", {
                  date: custom.bakedAt
                })
              : ""
          })}
        </Caption>
      );
    }

    return (
      <FlexColumn gap={SPACING.md}>
        {sourceAnchored && (
          <Caption color="muted">
            {t("pass3_24.timeline.customCurves.sourceClockHint")}
          </Caption>
        )}
        {bakedFrom && (
          <Caption color="muted">
            {t("pass3_24.timeline.customCurves.bakedFrom", {
              kind: bakedFrom.kind
            })}
          </Caption>
        )}
        {curves.map((curve, curveIndex) => (
          <CurveEditor
            key={`${curve.property}-${curveIndex}`}
            curve={curve}
            curveIndex={curveIndex}
            labelPrefix={labelPrefix}
            sourceAnchored={sourceAnchored}
            onPatchCurve={patchCurve}
            onRemoveCurve={removeCurve}
            onAddKeyframe={addKeyframe}
            onPatchKeyframe={patchKeyframe}
            onRemoveKeyframe={removeKeyframe}
          />
        ))}
        <Caption color="muted">
          {sourceAnchored
            ? t("pass3_24.timeline.customCurves.sourceColumnsHint")
            : t("pass3_24.timeline.customCurves.normalizedColumnsHint")}{" "}
          {t("pass3_24.timeline.customCurves.easingOptions", {
            options: EASING_HINT
          })}
        </Caption>
        {curvesError && (
          <AlertBanner severity="warning" compact>
            {t("pass3_24.timeline.customCurves.curvesWillNotPlay", {
              error: curvesError
            })}
          </AlertBanner>
        )}
        <EditorButton
          size="small"
          variant="outlined"
          startIcon={<AddOutlinedIcon />}
          onClick={addCurve}
          disabled={nextProperty === undefined}
        >
          {t("pass3_24.timeline.customCurves.addCurve")}
        </EditorButton>
      </FlexColumn>
    );
  }
);

ClipCustomCurves.displayName = "ClipCustomCurves";
