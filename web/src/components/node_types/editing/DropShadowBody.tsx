/**
 * DropShadowBody — bespoke body for `lib.image.effects.DropShadow`.
 *
 * Preview on top, then controls:
 *   - Shadow Color picker
 *   - Offset X / Offset Y sliders (bipolar)
 *   - Radius (px) / Intensity sliders (unipolar)
 */

import React, { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";

import { FlexRow } from "../../ui_primitives";
import HandleColumn from "../../node/HandleColumn";
import ImagePreview from "./ImagePreview";
import { NodeOutputs } from "../../node/NodeOutputs";
import NodeProgress from "../../node/NodeProgress";
import ColorPicker from "../../inputs/ColorPicker";

import type { NodeMetadata } from "../../../stores/ApiTypes";
import type { NodeData } from "../../../stores/NodeData";
import { useColorProperty } from "./colorProperty";
import { useLiveSliderWriter } from "../../../hooks/nodes/useLiveSliderWriter";
import { useNodeOutput } from "../../../hooks/nodes/useNodeIO";
import {
  AdjustmentSlider,
  clamp,
  type SliderSpec
} from "./AdjustmentSlider";
import "./editingBodies.css";

export const DROP_SHADOW_NODE_TYPE = "lib.image.effects.DropShadow";

const SLIDERS: ReadonlyArray<SliderSpec> = [
  { name: "offset_x",    label: "Offset X",    min: -0.5, max: 0.5, step: 0.01, default: 0.02, bipolar: true },
  { name: "offset_y",    label: "Offset Y",    min: -0.5, max: 0.5, step: 0.01, default: 0.02, bipolar: true },
  { name: "blur_radius", label: "Radius (px)", min: 0,    max: 40,  step: 0.5,  default: 8,    bipolar: false },
  { name: "intensity",   label: "Intensity",   min: 0,    max: 4,   step: 0.05, default: 0.6,  bipolar: false }
];

interface DropShadowBodyProps {
  id: string;
  nodeType: string;
  nodeMetadata: NodeMetadata;
  data: NodeData;
  workflowId: string;
  status?: string;
  isOutputNode: boolean;
}

const DropShadowBodyInner: React.FC<DropShadowBodyProps> = ({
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

  const { setProperty, setPropertyComplete } =
    useLiveSliderWriter({ nodeId: id, nodeType });

  const handleSliderChange = useCallback(
    (name: string, v: number) => {
      const spec = SLIDERS.find((s) => s.name === name);
      if (!spec) return;
      setProperty(name, clamp(v, spec.min, spec.max));
    },
    [setProperty]
  );

  const { color: shadowColor, onColorChange: handleColorChange } = useColorProperty(
    props,
    "color",
    "#000000",
    setProperty,
    setPropertyComplete
  );

  return (
    <div className="nt-editing-body drop-shadow-body" data-bespoke-body="DropShadow">
      <HandleColumn id={id} properties={imageProperty} />
      <div className="preview-area">
        <ImagePreview value={previewValue} />
      </div>

      <FlexRow className="color-row" align="center" justify="space-between">
        <span className="color-label">{t("i18n-next80.dropShadow.shadowColor")}</span>
        <ColorPicker
          color={shadowColor}
          onColorChange={handleColorChange}
          showCustom
        />
      </FlexRow>

      <div className="controls">
        {SLIDERS.map((spec) => {
          const raw = Number(props[spec.name] ?? spec.default);
          const value = clamp(raw, spec.min, spec.max);
          return (
            <AdjustmentSlider
              key={spec.name}
              spec={{ ...spec, label: t(`i18n-next80.dropShadow.sliders.${spec.name}`) }}
              value={value}
              onChange={handleSliderChange}
              onCommit={setPropertyComplete}
            />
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

export const DropShadowBody = memo(DropShadowBodyInner);
DropShadowBody.displayName = "DropShadowBody";

export default DropShadowBody;
