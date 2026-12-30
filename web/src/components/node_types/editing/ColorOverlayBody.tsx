/**
 * ColorOverlayBody — bespoke body for `lib.image.effects.ColorOverlay`.
 *
 * Preview on top, then a color row and one slider:
 *   - Amount: 0–1
 */

import React, { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";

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

export const COLOR_OVERLAY_NODE_TYPE = "lib.image.effects.ColorOverlay";

const SLIDERS: ReadonlyArray<SliderSpec> = [
  { name: "amount", label: "Amount", min: 0, max: 1, step: 0.01, default: 0.5, bipolar: false }
];

interface ColorOverlayBodyProps {
  id: string;
  nodeType: string;
  nodeMetadata: NodeMetadata;
  data: NodeData;
  workflowId: string;
  status?: string;
  isOutputNode: boolean;
}

const ColorOverlayBodyInner: React.FC<ColorOverlayBodyProps> = ({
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

  const { setProperty, setPropertyComplete } = useLiveSliderWriter({ nodeId: id, nodeType });

  const { color: colorHex, onColorChange: handleColorChange } = useColorProperty(
    props,
    "color",
    "#ff0000",
    setProperty,
    setPropertyComplete
  );

  const handleChange = useCallback(
    (name: string, v: number) => {
      const spec = SLIDERS.find((s) => s.name === name);
      if (!spec) return;
      setProperty(name, clamp(v, spec.min, spec.max));
    },
    [setProperty]
  );

  return (
    <div className="nt-editing-body color-overlay-body" data-bespoke-body="ColorOverlay">
      <HandleColumn id={id} properties={imageProperty} />
      <div className="preview-area">
        <ImagePreview value={previewValue} />
      </div>

      <div className="color-row">
        <span className="color-row-label">{t("i18n-next80.colorOverlay.color")}</span>
        <ColorPicker
          color={colorHex}
          onColorChange={handleColorChange}
          showCustom={true}
          isNodeProperty={true}
        />
      </div>

      <div className="controls">
        {SLIDERS.map((spec) => {
          const raw = Number(props[spec.name] ?? spec.default);
          const value = clamp(raw, spec.min, spec.max);
          return (
            <AdjustmentSlider
              key={spec.name}
              spec={{ ...spec, label: t(`i18n-next80.colorOverlay.sliders.${spec.name}`) }}
              value={value}
              onChange={handleChange}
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

export const ColorOverlayBody = memo(ColorOverlayBodyInner);
ColorOverlayBody.displayName = "ColorOverlayBody";

export default ColorOverlayBody;
