/**
 * ResizeImageBody — bespoke body for `nodetool.image.ResizeImage`.
 *
 * Unified Scale / Resize / Fit controls behind a mode toggle.
 */

import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { LinkIcon, LinkOffIcon } from "@nodetool-ai/ui/icons";

import { SPACING, FlexRow, NodeSlider, StateIconButton, ToggleGroup, ToggleOption, MediaLabel, EditorButton } from "../../ui_primitives";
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
import { RESIZE_IMAGE_NODE_TYPE } from "../../../constants/nodeTypes";
import "./ResizeImageBody.css";

type ResizeImageMode = "scale" | "dimensions" | "fit";

const PRESETS: ReadonlyArray<number> = [256, 512, 768, 1024];
const SCALE_MIN = 0.1;
const SCALE_MAX = 10;

interface ResizeImageBodyProps {
  id: string;
  nodeType: string;
  nodeMetadata: NodeMetadata;
  data: NodeData;
  workflowId: string;
  status?: string;
  isOutputNode: boolean;
}

const ResizeImageBodyInner: React.FC<ResizeImageBodyProps> = ({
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

  const props = data.properties ?? {};
  const mode = (String(props.mode ?? "dimensions") as ResizeImageMode) || "dimensions";
  const scale = Math.max(
    SCALE_MIN,
    Math.min(SCALE_MAX, Number(props.scale ?? 1))
  );
  const widthValue = Number(props.width ?? widthProperty?.default ?? 512);
  const heightValue = Number(props.height ?? heightProperty?.default ?? 512);

  const previewValue = useNodeOutput(workflowId, id);
  const previewRef = useMemo(() => asImageRef(previewValue), [previewValue]);

  const { setProperty, setProperties, setPropertyComplete } = useLiveSliderWriter({
    nodeId: id,
    nodeType
  });

  const [chainLocked, setChainLocked] = useState(false);
  const aspectRef = useRef<number | null>(null);
  useEffect(() => {
    if (chainLocked && aspectRef.current === null && widthValue > 0 && heightValue > 0) {
      aspectRef.current = widthValue / heightValue;
    }
    if (!chainLocked) {
      aspectRef.current = null;
    }
  }, [chainLocked, widthValue, heightValue]);

  const handleModeChange = useCallback(
    (_: React.MouseEvent<HTMLElement>, value: ResizeImageMode | null) => {
      if (value) {
        setProperty("mode", value);
        setPropertyComplete();
      }
    },
    [setProperty, setPropertyComplete]
  );

  const handleScaleChange = useCallback(
    (_: Event, v: number | number[]) => {
      const raw = Array.isArray(v) ? v[0] : v;
      const next = Math.max(SCALE_MIN, Math.min(SCALE_MAX, raw));
      setProperty("scale", Math.round(next * 100) / 100);
    },
    [setProperty]
  );

  const dimMin = mode === "dimensions" ? 0 : 1;

  const setWidth = useCallback(
    (next: number) => {
      const w = Math.max(dimMin, Math.round(next));
      if (chainLocked && aspectRef.current && aspectRef.current > 0) {
        const h = Math.max(dimMin, Math.round(w / aspectRef.current));
        setProperties({ width: w, height: h });
      } else {
        setProperties({ width: w });
      }
    },
    [chainLocked, dimMin, setProperties]
  );

  const setHeight = useCallback(
    (next: number) => {
      const h = Math.max(dimMin, Math.round(next));
      if (chainLocked && aspectRef.current && aspectRef.current > 0) {
        const w = Math.max(dimMin, Math.round(h * aspectRef.current));
        setProperties({ width: w, height: h });
      } else {
        setProperties({ height: h });
      }
    },
    [chainLocked, dimMin, setProperties]
  );

  const applyPreset = useCallback(
    (size: number) => {
      setProperties({ width: size, height: size });
      setPropertyComplete();
    },
    [setProperties, setPropertyComplete]
  );

  return (
    <div className="resize-image-body nt-web-resize-image-body-99113f-styles" data-bespoke-body="ResizeImage">
      <div className="preview-area">
        <ImagePreview value={previewValue} />
        {previewRef?.width != null && previewRef.height != null && (
          <MediaLabel corner="bottom-right">
            {previewRef.width} × {previewRef.height}
          </MediaLabel>
        )}
        <HandleColumn id={id} properties={imageProperty} />
      </div>

      <div className="mode-row">
        <ToggleGroup
          quiet
          value={mode}
          exclusive
          onChange={handleModeChange}
          aria-label={t("i18n-next46.resizeImage.resizeMode")}
        >
          <ToggleOption value="scale">{t("i18n-next46.resizeImage.scale")}</ToggleOption>
          <ToggleOption value="dimensions">{t("i18n-next46.resizeImage.dimensions")}</ToggleOption>
          <ToggleOption value="fit">{t("i18n-next46.resizeImage.fit")}</ToggleOption>
        </ToggleGroup>
      </div>

      {mode === "scale" ? (
        <div className="scale-controls">
          <span className="ctrl-label">{t("i18n-next46.resizeImage.scale")}</span>
          <NodeSlider
            min={SCALE_MIN}
            max={SCALE_MAX}
            step={0.1}
            value={scale}
            onChange={handleScaleChange}
            onChangeCommitted={setPropertyComplete}
            aria-label={t("i18n-next46.resizeImage.scaleFactor")}
          />
          <span className="ctrl-value">{scale.toFixed(2)}×</span>
        </div>
      ) : (
        <>
          <FlexRow className="controls-row" align="flex-end" gap={0.5}>
            <div className="dim-field">
              {widthProperty && (
                <NumberInput
                  id={`resize-image-width-${id}`}
                  nodeId={id}
                  name="width"
                  description={widthProperty.description ?? t("i18n-next46.resizeImage.targetWidth")}
                  value={widthValue}
                  min={mode === "dimensions" ? 0 : (widthProperty.min ?? 1)}
                  max={widthProperty.max ?? 8192}
                  size="small"
                  color="secondary"
                  inputType="int"
                  showSlider={false}
                  onChange={(_, value) => setWidth(value)}
                  onChangeComplete={setPropertyComplete}
                />
              )}
            </div>
            {mode === "dimensions" && (
              <StateIconButton
                size="small"
                isActive={chainLocked}
                icon={<LinkOffIcon fontSize="small" />}
                activeIcon={<LinkIcon fontSize="small" />}
                tooltip={chainLocked ? t("i18n-next46.resizeImage.unlockAspectRatio") : t("i18n-next46.resizeImage.lockAspectRatio")}
                ariaLabel={chainLocked ? t("i18n-next46.resizeImage.unlockAspectRatio") : t("i18n-next46.resizeImage.lockAspectRatio")}
                onClick={() => setChainLocked((v) => !v)}
              />
            )}
            <div className="dim-field">
              {heightProperty && (
                <NumberInput
                  id={`resize-image-height-${id}`}
                  nodeId={id}
                  name="height"
                  description={heightProperty.description ?? t("i18n-next46.resizeImage.targetHeight")}
                  value={heightValue}
                  min={mode === "dimensions" ? 0 : (heightProperty.min ?? 1)}
                  max={heightProperty.max ?? 8192}
                  size="small"
                  color="secondary"
                  inputType="int"
                  showSlider={false}
                  onChange={(_, value) => setHeight(value)}
                  onChangeComplete={setPropertyComplete}
                />
              )}
            </div>
          </FlexRow>

          {mode === "fit" && (
            <div className="presets-row">
              <span className="presets-label">{t("i18n-next46.resizeImage.presets")}</span>
              {PRESETS.map((size) => {
                const active = widthValue === size && heightValue === size;
                return (
                  <EditorButton
                    key={size}
                    variant="text"
                    density="compact"
                    className={`preset-chip nodrag${active ? " active" : ""}`}
                    onClick={() => applyPreset(size)}
                    aria-label={t("i18n-next46.resizeImage.setSize", { size })}
                  >
                    {size}
                  </EditorButton>
                );
              })}
            </div>
          )}
        </>
      )}

      {!isOutputNode && (
        <div className="outputs-row">
          <NodeOutputs id={id} outputs={nodeMetadata.outputs} />
        </div>
      )}

      {status === "running" && <NodeProgress id={id} workflowId={workflowId} />}
    </div>
  );
};

export const ResizeImageBody = memo(ResizeImageBodyInner);
ResizeImageBody.displayName = "ResizeImageBody";

export { RESIZE_IMAGE_NODE_TYPE };
export default ResizeImageBody;
