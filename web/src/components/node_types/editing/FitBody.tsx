/**
 * FitBody — bespoke body for `nodetool.image.Fit`.
 *
 * Preview on top with a dimensions badge, W/H number inputs underneath,
 * and a row of common-size presets (256, 512, 768, 1024) that write both
 * dimensions in one commit. Fit's underlying transform is a cover-fit
 * resize, so there is no aspect-ratio toggle — the user is choosing the
 * target frame.
 */

import React, { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";

import { SPACING, MediaLabel, FlexRow, EditorButton } from "../../ui_primitives";
import HandleColumn from "../../node/HandleColumn";
import ImagePreview from "./ImagePreview";
import { NodeOutputs } from "../../node/NodeOutputs";
import NodeProgress from "../../node/NodeProgress";
import NumberInput from "../../inputs/NumberInput";

import type { NodeMetadata } from "../../../stores/ApiTypes";
import type { NodeData } from "../../../stores/NodeData";
import { useLiveSliderWriter } from "../../../hooks/nodes/useLiveSliderWriter";
import { useNodeOutput } from "../../../hooks/nodes/useNodeIO";
import { asImageRef } from "../../../utils/imageRef";
import { FIT_NODE_TYPE } from "../../../constants/nodeTypes";
import "./FitBody.css";

const PRESETS: ReadonlyArray<number> = [256, 512, 768, 1024];

interface FitBodyProps {
  id: string;
  nodeType: string;
  nodeMetadata: NodeMetadata;
  data: NodeData;
  workflowId: string;
  status?: string;
  isOutputNode: boolean;
}

const FitBodyInner: React.FC<FitBodyProps> = ({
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
  const widthProperty = useMemo(
    () => properties.find((p) => p.name === "width"),
    [properties]
  );
  const heightProperty = useMemo(
    () => properties.find((p) => p.name === "height"),
    [properties]
  );

  const widthValue = Number(
    data.properties?.width ?? widthProperty?.default ?? 512
  );
  const heightValue = Number(
    data.properties?.height ?? heightProperty?.default ?? 512
  );

  const previewValue = useNodeOutput(workflowId, id);
  const previewRef = useMemo(() => asImageRef(previewValue), [previewValue]);

  const { setProperties, setPropertyComplete } = useLiveSliderWriter({
    nodeId: id,
    nodeType
  });

  const handleWidthChange = useCallback(
    (_: React.ChangeEvent<HTMLInputElement> | null, value: number) => {
      setProperties({ width: Math.max(1, Math.round(value)) });
    },
    [setProperties]
  );
  const handleHeightChange = useCallback(
    (_: React.ChangeEvent<HTMLInputElement> | null, value: number) => {
      setProperties({ height: Math.max(1, Math.round(value)) });
    },
    [setProperties]
  );

  const applyPreset = useCallback(
    (size: number) => {
      setProperties({ width: size, height: size });
      setPropertyComplete();
    },
    [setProperties, setPropertyComplete]
  );

  return (
    <div className="fit-body nt-web-fit-body-ed6199-styles" data-bespoke-body="Fit">
      <div className="preview-area">
        <ImagePreview value={previewValue} />
        {previewRef?.width != null && previewRef.height != null && (
          <MediaLabel corner="bottom-right">
            {previewRef.width} × {previewRef.height}
          </MediaLabel>
        )}
        <HandleColumn id={id} properties={imageProperty} />
      </div>

      <FlexRow className="controls-row" align="flex-end" gap={0.5}>
        <div className="dim-field">
          {widthProperty && (
            <NumberInput
              id={`fit-width-${id}`}
              nodeId={id}
              name="width"
              description={widthProperty.description ?? t("i18n-next46.fit.targetWidth")}
              value={widthValue}
              min={widthProperty.min ?? 1}
              max={widthProperty.max ?? 8192}
              size="small"
              color="secondary"
              inputType="int"
              showSlider={false}
              onChange={handleWidthChange}
              onChangeComplete={setPropertyComplete}
            />
          )}
        </div>
        <div className="dim-field">
          {heightProperty && (
            <NumberInput
              id={`fit-height-${id}`}
              nodeId={id}
              name="height"
              description={heightProperty.description ?? t("i18n-next46.fit.targetHeight")}
              value={heightValue}
              min={heightProperty.min ?? 1}
              max={heightProperty.max ?? 8192}
              size="small"
              color="secondary"
              inputType="int"
              showSlider={false}
              onChange={handleHeightChange}
              onChangeComplete={setPropertyComplete}
            />
          )}
        </div>
      </FlexRow>

      <div className="presets-row">
        <span className="presets-label">{t("i18n-next46.fit.presets")}</span>
        {PRESETS.map((size) => {
          const active = widthValue === size && heightValue === size;
          return (
            <EditorButton
              key={size}
              variant="text"
              density="compact"
              className={`preset-chip nodrag${active ? " active" : ""}`}
              onClick={() => applyPreset(size)}
              aria-label={t("i18n-next46.fit.setSize", { size })}
            >
              {size}
            </EditorButton>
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

export const FitBody = memo(FitBodyInner);
FitBody.displayName = "FitBody";

export { FIT_NODE_TYPE };
export default FitBody;
