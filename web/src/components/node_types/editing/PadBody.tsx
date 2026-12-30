/**
 * PadBody — bespoke body for `lib.image.warp.Pad`.
 *
 * Preview on top, four unipolar sliders (Left, Top, Right, Bottom, each 0→4×
 * source dimension), and a fill-color picker.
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

export const PAD_NODE_TYPE = "lib.image.warp.Pad";

const SLIDERS: ReadonlyArray<SliderSpec> = [
  { name: "left",   label: "Left",   min: 0, max: 4, step: 0.01, default: 0, bipolar: false },
  { name: "top",    label: "Top",    min: 0, max: 4, step: 0.01, default: 0, bipolar: false },
  { name: "right",  label: "Right",  min: 0, max: 4, step: 0.01, default: 0, bipolar: false },
  { name: "bottom", label: "Bottom", min: 0, max: 4, step: 0.01, default: 0, bipolar: false }
];

interface PadBodyProps {
  id: string;
  nodeType: string;
  nodeMetadata: NodeMetadata;
  data: NodeData;
  workflowId: string;
  status?: string;
  isOutputNode: boolean;
}

const PadBodyInner: React.FC<PadBodyProps> = ({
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

  const { setProperty, setPropertyComplete } = useLiveSliderWriter({
    nodeId: id,
    nodeType
  });

  const handleSliderChange = useCallback(
    (name: string, v: number) => {
      const spec = SLIDERS.find((s) => s.name === name);
      if (!spec) return;
      setProperty(name, clamp(v, spec.min, spec.max));
    },
    [setProperty]
  );

  const { color: colorValue, onColorChange: handleColorChange } = useColorProperty(
    props,
    "color",
    "#00000000",
    setProperty,
    setPropertyComplete
  );

  return (
    <div className="nt-editing-body pad-body" data-bespoke-body="Pad">
      <HandleColumn id={id} properties={imageProperty} />
      <div className="preview-area">
        <ImagePreview value={previewValue} />
      </div>

      <div className="controls">
        <span className="ctrl-label">{t("i18n-next80.pad.fill")}</span>
        <div style={{ gridColumn: "2 / 4" }}>
          <ColorPicker
            color={colorValue}
            onColorChange={handleColorChange}
            showCustom
          />
        </div>

        {SLIDERS.map((spec) => {
          const raw = Number(props[spec.name] ?? spec.default);
          const value = clamp(raw, spec.min, spec.max);
          return (
            <AdjustmentSlider
              key={spec.name}
              spec={{ ...spec, label: t(`i18n-next80.pad.sliders.${spec.name}`) }}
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

export const PadBody = memo(PadBodyInner);
PadBody.displayName = "PadBody";

export default PadBody;
