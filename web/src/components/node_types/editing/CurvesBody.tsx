/**
 * CurvesBody — bespoke body for `lib.image.color_grading.Curves`.
 *
 * Preview on top, eight sliders organized into two sections:
 *   - Tonal: Black Point, White Point, Shadows, Midtones, Highlights
 *   - RGB Midtones: Red, Green, Blue
 * Plus a reset button that returns every slider to its defaults.
 */

import React, { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { RestartAltIcon } from "@nodetool-ai/ui/icons";

import { FlexRow, StateIconButton } from "../../ui_primitives";
import HandleColumn from "../../node/HandleColumn";
import ImagePreview from "./ImagePreview";
import { NodeOutputs } from "../../node/NodeOutputs";
import NodeProgress from "../../node/NodeProgress";

import type { NodeMetadata } from "../../../stores/ApiTypes";
import type { NodeData } from "../../../stores/NodeData";
import { useLiveSliderWriter } from "../../../hooks/nodes/useLiveSliderWriter";
import { useNodeOutput } from "../../../hooks/nodes/useNodeIO";
import { CURVES_NODE_TYPE } from "../../../constants/nodeTypes";
import {
  AdjustmentSlider,
  clamp,
  type SliderSpec
} from "./AdjustmentSlider";
import "./editingBodies.css";

const TONAL_SLIDERS: ReadonlyArray<SliderSpec> = [
  { name: "black_point", label: "Black point", min: 0, max: 0.5, step: 0.01, default: 0, bipolar: false },
  { name: "white_point", label: "White point", min: 0.5, max: 1, step: 0.01, default: 1, bipolar: false },
  { name: "shadows", label: "Shadows", min: -0.5, max: 0.5, step: 0.01, default: 0, bipolar: true },
  { name: "midtones", label: "Midtones", min: -0.5, max: 0.5, step: 0.01, default: 0, bipolar: true },
  { name: "highlights", label: "Highlights", min: -0.5, max: 0.5, step: 0.01, default: 0, bipolar: true }
];

const RGB_SLIDERS: ReadonlyArray<SliderSpec> = [
  { name: "red_midtones", label: "Red", min: -0.5, max: 0.5, step: 0.01, default: 0, bipolar: true },
  { name: "green_midtones", label: "Green", min: -0.5, max: 0.5, step: 0.01, default: 0, bipolar: true },
  { name: "blue_midtones", label: "Blue", min: -0.5, max: 0.5, step: 0.01, default: 0, bipolar: true }
];

const ALL_SLIDERS: ReadonlyArray<SliderSpec> = [...TONAL_SLIDERS, ...RGB_SLIDERS];

const channelClass = (name: string): string => {
  if (name === "red_midtones") return "red";
  if (name === "green_midtones") return "green";
  if (name === "blue_midtones") return "blue";
  return "";
};

interface CurvesBodyProps {
  id: string;
  nodeType: string;
  nodeMetadata: NodeMetadata;
  data: NodeData;
  workflowId: string;
  status?: string;
  isOutputNode: boolean;
}

const CurvesBodyInner: React.FC<CurvesBodyProps> = ({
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
  const previewValue = useNodeOutput(workflowId, id);

  const { setProperty, setProperties, setPropertyComplete } =
    useLiveSliderWriter({ nodeId: id, nodeType });

  const handleChange = useCallback(
    (name: string, v: number) => {
      const spec = ALL_SLIDERS.find((s) => s.name === name);
      if (!spec) return;
      setProperty(name, clamp(v, spec.min, spec.max));
    },
    [setProperty]
  );

  const handleReset = useCallback(() => {
    const defaults: Record<string, unknown> = {};
    for (const s of ALL_SLIDERS) defaults[s.name] = s.default;
    setProperties(defaults);
    setPropertyComplete();
  }, [setProperties, setPropertyComplete]);

  return (
    <div className="nt-editing-body curves-body" data-bespoke-body="Curves">
      <HandleColumn id={id} properties={imageProperty} />
      <div className="preview-area">
        <ImagePreview value={previewValue} />
      </div>

      <div className="section">
        <FlexRow className="section-header" align="center" justify="space-between">
          <span className="section-title">{t("i18n-next80.curves.tonal")}</span>
          <StateIconButton
            size="small"
            icon={<RestartAltIcon fontSize="small" />}
            tooltip={t("i18n-next80.curves.reset")}
            ariaLabel={t("i18n-next80.curves.reset")}
            onClick={handleReset}
          />
        </FlexRow>
        <div className="controls">
          {TONAL_SLIDERS.map((spec) => {
            const raw = Number(props[spec.name] ?? spec.default);
            const value = clamp(raw, spec.min, spec.max);
            return (
              <AdjustmentSlider
                key={spec.name}
                spec={{ ...spec, label: t(`i18n-next80.curves.sliders.${spec.name}`) }}
                value={value}
                onChange={handleChange}
                onCommit={setPropertyComplete}
              />
            );
          })}
        </div>
      </div>

      <div className="section">
        <FlexRow className="section-header" align="center" justify="space-between">
          <span className="section-title">{t("i18n-next80.curves.rgbMidtones")}</span>
        </FlexRow>
        <div className="controls">
          {RGB_SLIDERS.map((spec) => {
            const raw = Number(props[spec.name] ?? spec.default);
            const value = clamp(raw, spec.min, spec.max);
            return (
              <AdjustmentSlider
                key={spec.name}
                spec={{ ...spec, label: t(`i18n-next80.curves.sliders.${spec.name}`) }}
                value={value}
                onChange={handleChange}
                onCommit={setPropertyComplete}
                labelClassName={channelClass(spec.name)}
              />
            );
          })}
        </div>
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

export const CurvesBody = memo(CurvesBodyInner);
CurvesBody.displayName = "CurvesBody";

export { CURVES_NODE_TYPE };
export default CurvesBody;
