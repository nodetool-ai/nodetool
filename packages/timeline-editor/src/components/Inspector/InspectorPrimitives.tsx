/**
 * Inspector primitives
 *
 * Timeline-specific inspector composition and undo adapters. Shared fields
 * live in `@nodetool-ai/ui` so other document editors use the same controls.
 */

import React, { memo, useCallback } from "react";
import {
  Card,
  Divider,
  FlexRow,
  SectionHeader,
  Slider,
  ToolbarIconButton,
  InspectorFieldRow,
  InspectorToggleRow as SharedInspectorToggleRow,
  type InspectorToggleRowProps,
  InspectorValueInput,
  type InspectorValueInputProps
} from "@nodetool-ai/ui";
import { SPACING } from "@nodetool-ai/ui/tokens";
import { useBatchedGesture } from "../../hooks/useBatchedGesture.js";

/**
 * Class for inline delete buttons at the right edge of a repeated row
 * (an animation, a curve, a keyframe, an effect).
 */
export const INSPECTOR_ROW_BUTTON_CLASS = "nt-timeline-inspector-row-btn";

/**
 * Class for the body of a collapsible inspector section: rows indented past
 * the section icon, with one micro gap between them.
 */
export const INSPECTOR_SECTION_CONTENT_CLASS =
  "nt-timeline-inspector-section-content";

/**
 * Class for the body of a generation section (AI edit, Extend, Image to video):
 * full-width labeled fields spanning the section.
 */
export const INSPECTOR_FORM_CLASS = "nt-timeline-inspector-form";

/** Class for a compact vertical section body (`padding-block: var(--nt-space-xs)`). */
export const INSPECTOR_SECTION_BODY_CLASS =
  "nt-timeline-inspector-section-body";

// ── Header ─────────────────────────────────────────────────────────────────

export interface InspectorHeaderAction {
  icon: React.ReactNode;
  label: string;
  onClick?: () => void;
  disabled?: boolean;
  variant?: "default" | "danger";
}

export interface InspectorHeaderProps {
  eyebrow: string;
  actions?: InspectorHeaderAction[];
}

/**
 * Eyebrow label + trailing action icon row (e.g. `+`, `✂`, `🗑`): the shared
 * `SectionHeader size="small"` at the inspector's control height.
 */
export const InspectorHeader: React.FC<InspectorHeaderProps> = memo(
  ({ eyebrow, actions }) => (
    <SectionHeader
      title={eyebrow}
      size="small"
      className="nt-timeline-inspector-header"
      action={
        actions && actions.length > 0 ? (
          <FlexRow align="center" gap={SPACING.micro}>
            {actions.map((action) => (
              <ToolbarIconButton
                key={action.label}
                icon={action.icon}
                tooltip={action.label}
                size="small"
                variant={action.variant === "danger" ? "error" : "default"}
                onClick={action.onClick}
                disabled={action.disabled}
              />
            ))}
          </FlexRow>
        ) : undefined
      }
    />
  )
);
InspectorHeader.displayName = "InspectorHeader";

// ── Identity card ──────────────────────────────────────────────────────────

/**
 * The card at the top of an inspector panel that names what it edits (a clip,
 * a shot): the shared outlined `Card`, setting the identity block apart from
 * the section list below it.
 */
export const InspectorCard: React.FC<{ children: React.ReactNode }> = memo(
  ({ children }) => (
    <Card
      variant="outlined"
      radius="lg"
      padding={SPACING.md}
      className="nt-timeline-inspector-card"
    >
      {children}
    </Card>
  )
);
InspectorCard.displayName = "InspectorCard";

export interface ClipIdentityCardProps {
  name: string;
  metadata: ReadonlyArray<string>;
  /** Track-type accent shown as a small swatch beside the metadata. */
  accentColor?: string;
  /** Trailing content under the metadata, such as the storyboard link. */
  children?: React.ReactNode;
}

/** "Dawn – open ending" + "video · 14.1s" identity block. */
export const ClipIdentityCard: React.FC<ClipIdentityCardProps> = memo(
  ({ name, metadata, accentColor, children }) => (
    <InspectorCard>
      <div className="nt-timeline-inspector-identity-name" title={name}>
        {name}
      </div>
      {metadata.length > 0 && (
        <div className="nt-timeline-inspector-identity-meta-row">
          <span
            className="nt-timeline-inspector-identity-swatch"
            style={
              accentColor
                ? ({
                    "--nt-timeline-inspector-accent": accentColor
                  } as React.CSSProperties)
                : undefined
            }
            aria-hidden
          />
          <span className="nt-timeline-inspector-identity-meta">
            {metadata.join(" · ")}
          </span>
        </div>
      )}
      {children}
    </InspectorCard>
  )
);
ClipIdentityCard.displayName = "ClipIdentityCard";

// ── Rows ────────────────────────────────────────────────────────────────────

export interface InspectorRowProps {
  label: React.ReactNode;
  children: React.ReactNode;
  htmlFor?: string;
}

export const InspectorRow: React.FC<InspectorRowProps> = memo(
  ({ label, children, htmlFor }) => (
    <InspectorFieldRow layout="inline" label={label} htmlFor={htmlFor}>
      {children}
    </InspectorFieldRow>
  )
);
InspectorRow.displayName = "InspectorRow";

// ── Static value ───────────────────────────────────────────────────────────

export { InspectorStaticValue } from "@nodetool-ai/ui";

// ── Shared inspector controls ─────────────────────────────────────────────

export { InspectorSelect } from "@nodetool-ai/ui";

/** Timeline rows keep the shared switch styling in the inline field layout. */
export const InspectorToggleRow = memo(function InspectorToggleRow(
  props: InspectorToggleRowProps
) {
  return <SharedInspectorToggleRow {...props} layout="inline" />;
});

/** Timeline adapter supplies undo batching to the shared value input. */
export const InspectorPillInput = memo(function InspectorPillInput(
  props: Omit<InspectorValueInputProps, "scrubGesture">
) {
  const gesture = useBatchedGesture(props.onCommit);
  return <InspectorValueInput {...props} scrubGesture={gesture} />;
});

// ── Slider row ─────────────────────────────────────────────────────────────

export interface InspectorSliderRowProps {
  label: string;
  value: number;
  /** Formatted readout shown right of the slider, e.g. "0.50", "45°", "80%". */
  display: string;
  min: number;
  max: number;
  step: number;
  disabled?: boolean;
  onChange: (value: number) => void;
  /**
   * Neutral/default value. When set, the filled portion of the rail originates
   * here instead of the left edge (bipolar, Lightroom-style), a tick marks the
   * neutral point, and double-clicking the rail resets the value to it.
   */
  origin?: number;
  /**
   * Double-click reset target when the default sits at an end of the range
   * (opacity 1, strength 1) and a fill from that end would read backwards.
   * Defaults to `origin`.
   */
  resetValue?: number;
}

/**
 * Label + full-width slider + mono value readout: the shared `Slider` in
 * `layout="row"`, compact. This wrapper only adds the undo-batched gesture.
 */
export const InspectorSliderRow: React.FC<InspectorSliderRowProps> = memo(
  ({
    label,
    value,
    display,
    min,
    max,
    step,
    disabled,
    onChange,
    origin,
    resetValue
  }) => {
    const gesture = useBatchedGesture(onChange);

    const handleChange = useCallback(
      (_e: Event, next: number | number[]) => {
        gesture.schedule(Array.isArray(next) ? next[0] : next);
      },
      [gesture]
    );

    const handleChangeCommitted = useCallback(
      (_e: React.SyntheticEvent | Event, next: number | number[]) => {
        gesture.commit(Array.isArray(next) ? next[0] : next);
      },
      [gesture]
    );

    return (
      <Slider
        layout="row"
        density="compact"
        label={label}
        display={display}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        origin={origin}
        aria-label={label}
        onChange={handleChange}
        onChangeCommitted={handleChangeCommitted}
        resetValue={resetValue}
        // Double-click reset is a single, discrete write — un-batched.
        onReset={onChange}
      />
    );
  }
);
InspectorSliderRow.displayName = "InspectorSliderRow";

// ── Section title (for CollapsibleSection title prop) ──────────────────────

export { InspectorSectionTitle } from "@nodetool-ai/ui";

// ── Section divider ────────────────────────────────────────────────────────

export const InspectorDivider: React.FC = memo(() => (
  <Divider spacing="normal" />
));
InspectorDivider.displayName = "InspectorDivider";
