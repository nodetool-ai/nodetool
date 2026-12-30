/**
 * OffsetBody — bespoke body for `lib.image.warp.Offset`.
 *
 * Preview on top, two bipolar sliders (dx, dy) and a compact wrap-mode
 * toggle group (Clamp / Repeat / Mirror) below.
 */

import React, { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";

import {
  ToggleOption,
  ToggleGroup
} from "../../ui_primitives";
import HandleColumn from "../../node/HandleColumn";
import ImagePreview from "./ImagePreview";
import { NodeOutputs } from "../../node/NodeOutputs";
import NodeProgress from "../../node/NodeProgress";

import type { NodeMetadata } from "../../../stores/ApiTypes";
import type { NodeData } from "../../../stores/NodeData";
import { useLiveSliderWriter } from "../../../hooks/nodes/useLiveSliderWriter";
import { useNodeOutput } from "../../../hooks/nodes/useNodeIO";
import {
  AdjustmentSlider,
  clamp,
  type SliderSpec
} from "./AdjustmentSlider";
import "./editingBodies.css";

export const OFFSET_NODE_TYPE = "lib.image.warp.Offset";

const SLIDERS: ReadonlyArray<SliderSpec> = [
  { name: "dx", label: "Offset X", min: -1, max: 1, step: 0.01, default: 0, bipolar: true },
  { name: "dy", label: "Offset Y", min: -1, max: 1, step: 0.01, default: 0, bipolar: true }
];

const WRAP_LABELS = ["Clamp", "Repeat", "Mirror"] as const;

interface OffsetBodyProps {
  id: string;
  nodeType: string;
  nodeMetadata: NodeMetadata;
  data: NodeData;
  workflowId: string;
  status?: string;
  isOutputNode: boolean;
}

const OffsetBodyInner: React.FC<OffsetBodyProps> = ({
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

  const wrapValue = clamp(Number(props.wrap ?? 1), 0, 2);

  const handleWrapChange = useCallback(
    (_: React.MouseEvent<HTMLElement>, v: string | null) => {
      if (v !== null) {
        setProperty("wrap", Number(v));
        setPropertyComplete();
      }
    },
    [setProperty, setPropertyComplete]
  );

  return (
    <div className="nt-editing-body offset-body" data-bespoke-body="Offset">
      <HandleColumn id={id} properties={imageProperty} />
      <div className="preview-area">
        <ImagePreview value={previewValue} />
      </div>

      <div className="controls">
        {SLIDERS.map((spec) => {
          const raw = Number(props[spec.name] ?? spec.default);
          const value = clamp(raw, spec.min, spec.max);
          return (
            <AdjustmentSlider
              key={spec.name}
              spec={{ ...spec, label: t(`i18n-next46.offset.sliders.${spec.name}`) }}
              value={value}
              onChange={handleSliderChange}
              onCommit={setPropertyComplete}
            />
          );
        })}

        <div className="wrap-row">
          <span className="wrap-label">{t("i18n-next46.offset.wrap")}</span>
          <ToggleGroup
            quiet
            value={String(Math.round(wrapValue))}
            exclusive
            onChange={handleWrapChange}
            size="small"
            aria-label={t("i18n-next46.offset.wrapMode")}
          >
            {WRAP_LABELS.map((label, i) => (
              <ToggleOption key={i} value={String(i)} aria-label={t(`i18n-next46.offset.wrapOptions.${label.toLowerCase()}`)}>
                {t(`i18n-next46.offset.wrapOptions.${label.toLowerCase()}`)}
              </ToggleOption>
            ))}
          </ToggleGroup>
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

export const OffsetBody = memo(OffsetBodyInner);
OffsetBody.displayName = "OffsetBody";

export default OffsetBody;
