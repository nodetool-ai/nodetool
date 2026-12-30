/**
 * HSLAdjustBody — bespoke body for `lib.image.color_grading.HSLAdjust`.
 *
 * Preview on top, a color-range dropdown plus three sliders (hue shift,
 * saturation, luminance) below. Sliders operate on the currently selected
 * color range; switching range leaves slider values intact.
 */

import React, { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";

import {
  NodeSlider,
  NodeSelect,
  NodeMenuItem,
  type SelectChangeEvent
} from "../../ui_primitives";
import HandleColumn from "../../node/HandleColumn";
import ImagePreview from "./ImagePreview";
import { NodeOutputs } from "../../node/NodeOutputs";
import NodeProgress from "../../node/NodeProgress";

import type { NodeMetadata } from "../../../stores/ApiTypes";
import type { NodeData } from "../../../stores/NodeData";
import { useLiveSliderWriter } from "../../../hooks/nodes/useLiveSliderWriter";
import { useNodeOutput } from "../../../hooks/nodes/useNodeIO";
import { HSL_ADJUST_NODE_TYPE } from "../../../constants/nodeTypes";
import "./editingBodies.css";

const COLOR_RANGES = [
  "all",
  "reds",
  "oranges",
  "yellows",
  "greens",
  "cyans",
  "blues",
  "purples",
  "magentas"
] as const;
type ColorRange = (typeof COLOR_RANGES)[number];

interface SliderSpec {
  name: string;
  label: string;
}

const SLIDERS: ReadonlyArray<SliderSpec> = [
  { name: "hue_shift", label: "Hue" },
  { name: "saturation", label: "Sat" },
  { name: "luminance", label: "Lum" }
];

interface HSLAdjustBodyProps {
  id: string;
  nodeType: string;
  nodeMetadata: NodeMetadata;
  data: NodeData;
  workflowId: string;
  status?: string;
  isOutputNode: boolean;
}

const clamp1 = (v: number) => Math.max(-1, Math.min(1, v));

const HSLAdjustBodyInner: React.FC<HSLAdjustBodyProps> = ({
  id,
  nodeType,
  nodeMetadata,
  data,
  workflowId,
  status,
  isOutputNode
}) => {
  const { t } = useTranslation();

  const properties = nodeMetadata.properties ?? [];
  const imageProperty = useMemo(
    () => properties.filter((p) => p.name === "image"),
    [properties]
  );

  const props = data.properties ?? {};
  const rawRange = String(props.color_range ?? "all");
  const colorRange: ColorRange = (COLOR_RANGES as readonly string[]).includes(
    rawRange
  )
    ? (rawRange as ColorRange)
    : "all";

  const previewValue = useNodeOutput(workflowId, id);

  const { setProperty, setPropertyComplete } = useLiveSliderWriter({
    nodeId: id,
    nodeType
  });

  const handleRangeChange = useCallback(
    (event: SelectChangeEvent<unknown>) => {
      setProperty("color_range", event.target.value as ColorRange);
      setPropertyComplete();
    },
    [setProperty, setPropertyComplete]
  );

  const handleSliderChange = useCallback(
    (name: string, v: number) => {
      setProperty(name, clamp1(Math.round(v * 100) / 100));
    },
    [setProperty]
  );

  return (
    <div
      className="nt-editing-body hsl-adjust-body"
      style={{ "--nt-ctrl-value-min-width": "36px" } as React.CSSProperties}
      data-bespoke-body="HSLAdjust"
    >
      <HandleColumn id={id} properties={imageProperty} />
      <div className="preview-area">
        <ImagePreview value={previewValue} />
      </div>

      <div className="controls">
        <span className="ctrl-label">{t("i18n-next46.hslAdjust.range")}</span>
        <NodeSelect
          className="range-select"
          value={colorRange}
          onChange={handleRangeChange}
          aria-label={t("i18n-next46.hslAdjust.colorRange")}
        >
          {COLOR_RANGES.map((r) => (
            <NodeMenuItem key={r} value={r}>
              {t(`i18n-next46.hslAdjust.ranges.${r}`)}
            </NodeMenuItem>
          ))}
        </NodeSelect>

        {SLIDERS.map((spec) => {
          const value = clamp1(Number(props[spec.name] ?? 0));
          return (
            <React.Fragment key={spec.name}>
              <span className="ctrl-label">{t(`i18n-next46.hslAdjust.sliders.${spec.name}`)}</span>
              <NodeSlider
                min={-1}
                max={1}
                step={0.01}
                value={value}
                onChange={(_: Event, v: number | number[]) =>
                  handleSliderChange(
                    spec.name,
                    Array.isArray(v) ? v[0] : v
                  )
                }
                onChangeCommitted={setPropertyComplete}
                aria-label={t("i18n-next46.hslAdjust.adjustment", {
                  label: t(`i18n-next46.hslAdjust.sliders.${spec.name}`)
                })}
              />
              <span className="ctrl-value">
                {value > 0 ? "+" : ""}
                {value.toFixed(2)}
              </span>
            </React.Fragment>
          );
        })}
      </div>

      {!isOutputNode && (
        <div className="outputs-row">
          <NodeOutputs id={id} outputs={nodeMetadata.outputs} />
        </div>
      )}

      {status === "running" && <NodeProgress id={id} workflowId={workflowId} />}
    </div>
  );
};

export const HSLAdjustBody = memo(HSLAdjustBodyInner);
HSLAdjustBody.displayName = "HSLAdjustBody";

export { HSL_ADJUST_NODE_TYPE };
export default HSLAdjustBody;
