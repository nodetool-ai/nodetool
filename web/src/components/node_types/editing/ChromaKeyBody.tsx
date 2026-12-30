/**
 * ChromaKeyBody — bespoke body for `lib.image.keyer.ChromaKey`.
 *
 * Preview on top, key-color picker, then three unipolar sliders:
 *   Tolerance, Softness, Spill suppression.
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

export const CHROMA_KEY_NODE_TYPE = "lib.image.keyer.ChromaKey";

const SLIDERS: ReadonlyArray<SliderSpec> = [
  { name: "tolerance", label: "Tolerance", min: 0, max: 1, step: 0.01, default: 0.1,  bipolar: false },
  { name: "softness",  label: "Softness",  min: 0, max: 1, step: 0.01, default: 0.05, bipolar: false },
  { name: "spill",     label: "Spill",     min: 0, max: 1, step: 0.01, default: 0.5,  bipolar: false }
];

interface ChromaKeyBodyProps {
  id: string;
  nodeType: string;
  nodeMetadata: NodeMetadata;
  data: NodeData;
  workflowId: string;
  status?: string;
  isOutputNode: boolean;
}

const ChromaKeyBodyInner: React.FC<ChromaKeyBodyProps> = ({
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

  const { color: hexColor, onColorChange: handleColorChange } = useColorProperty(
    props,
    "key_color",
    "#00ff00",
    setProperty,
    setPropertyComplete
  );

  return (
    <div className="nt-editing-body chroma-key-body" data-bespoke-body="ChromaKey">
      <HandleColumn id={id} properties={imageProperty} />
      <div className="preview-area">
        <ImagePreview value={previewValue} />
      </div>

      <div className="controls">
        <span className="ctrl-label">{t("i18n-next80.chromaKey.keyColor")}</span>
        <span style={{ gridColumn: "2 / 4", display: "flex", alignItems: "center" }}>
          <ColorPicker
            color={hexColor}
            onColorChange={handleColorChange}
            showCustom={true}
            isNodeProperty={true}
          />
        </span>

        {SLIDERS.map((spec) => {
          const raw = Number(props[spec.name] ?? spec.default);
          const value = clamp(raw, spec.min, spec.max);
          return (
            <AdjustmentSlider
              key={spec.name}
              spec={{ ...spec, label: t(`i18n-next80.chromaKey.sliders.${spec.name}`) }}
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

export const ChromaKeyBody = memo(ChromaKeyBodyInner);
ChromaKeyBody.displayName = "ChromaKeyBody";

export default ChromaKeyBody;
