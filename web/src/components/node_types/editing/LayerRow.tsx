/**
 * LayerRow — single row in CompositorBody's layer list.
 *
 * Layout: [thumbnail] [opacity slider] [blend-mode select] [visibility]
 *          [delete]. Thumbnail is a 36×36 thumb sourced from the
 *         upstream-edge value, or a placeholder when nothing is wired.
 *
 * Pure controlled component — all callbacks take the row index so the
 * parent body (CompositorBody) owns mutation of `properties.layers`
 * and `dynamic_properties`.
 */

import React, { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { VisibilityIcon, VisibilityOffIcon, DeleteOutlineIcon, ImageIcon } from "@nodetool-ai/ui/icons";

import { SelectField, StateIconButton } from "../../ui_primitives";
import NumberInput from "../../inputs/NumberInput";

import {
  BLEND_MODES,
  type CompositorBlendMode,
  type CompositorLayerState
} from "./CompositorBody";
import "./LayerRow.css";

export interface LayerRowProps {
  /** Positional index of this layer in CompositorBody's sorted list. */
  index: number;
  /** The `image_N` dynamic-property key this row binds to. */
  propertyKey: string;
  state: CompositorLayerState;
  /** Resolved thumbnail URL (`useImageUrls`), if the input is wired. */
  imageUrl?: string;
  onOpacityChange: (index: number, value: number) => void;
  onOpacityComplete: () => void;
  onBlendChange: (index: number, value: CompositorBlendMode) => void;
  onToggleVisible: (index: number) => void;
  onDelete: (index: number) => void;
}

const LayerRowImpl: React.FC<LayerRowProps> = ({
  index,
  propertyKey,
  state,
  imageUrl,
  onOpacityChange,
  onOpacityComplete,
  onBlendChange,
  onToggleVisible,
  onDelete
}) => {
  const { t } = useTranslation();
  const blendOptions = useMemo(
    () =>
      BLEND_MODES.map((option) => ({
        ...option,
        label: t(`i18n-next34.layerRow.blendModeOption.${option.value}`)
      })),
    [t]
  );

  const handleOpacity = useCallback(
    (_: React.ChangeEvent<HTMLInputElement> | null, value: number) =>
      onOpacityChange(index, value),
    [index, onOpacityChange]
  );

  const handleBlend = useCallback(
    (value: string) => onBlendChange(index, value as CompositorBlendMode),
    [index, onBlendChange]
  );

  const handleToggleVisible = useCallback(
    () => onToggleVisible(index),
    [index, onToggleVisible]
  );

  const handleDelete = useCallback(() => onDelete(index), [index, onDelete]);

  return (
    <div
      className={`layer-row ${state.visible ? "" : "is-hidden"}`}
      data-layer-key={propertyKey}
    >
      <div
        className="thumb"
        aria-label={t("i18n-next34.layerRow.thumbnail", { index: index + 1 })}
      >
        {imageUrl ? (
          <img src={imageUrl} alt="" />
        ) : (
          <ImageIcon fontSize="small" />
        )}
      </div>

      <div className="opacity">
        <NumberInput
          id={`layer-opacity-${propertyKey}`}
          nodeId=""
          name="opacity"
          description={t("i18n-next34.layerRow.opacityDescription")}
          value={state.opacity}
          min={0}
          max={1}
          size="small"
          color="secondary"
          inputType="float"
          showSlider={true}
          hideLabel
          onChange={handleOpacity}
          onChangeComplete={onOpacityComplete}
        />
      </div>

      <div className="blend">
        <SelectField
          label={t("i18n-next34.layerRow.blendMode", { index: index + 1 })}
          hideLabel
          value={state.blend_mode}
          onChange={handleBlend}
          options={blendOptions}
          size="small"
          variant="standard"
          className="blend-select"
        />
      </div>

      <StateIconButton
        className="vis-btn"
        icon={state.visible ? <VisibilityIcon fontSize="small" /> : <VisibilityOffIcon fontSize="small" />}
        onClick={handleToggleVisible}
        ariaLabel={
          state.visible
            ? t("i18n-next34.layerRow.hide")
            : t("i18n-next34.layerRow.show")
        }
        tooltip={
          state.visible
            ? t("i18n-next34.layerRow.hide")
            : t("i18n-next34.layerRow.show")
        }
      />

      <StateIconButton
        className="del-btn"
        icon={<DeleteOutlineIcon fontSize="small" />}
        onClick={handleDelete}
        ariaLabel={t("i18n-next34.layerRow.delete")}
        tooltip={t("i18n-next34.layerRow.delete")}
      />
    </div>
  );
};

export const LayerRow = memo(LayerRowImpl);
LayerRow.displayName = "LayerRow";

export default LayerRow;
