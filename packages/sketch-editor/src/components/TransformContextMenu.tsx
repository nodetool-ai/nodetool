import React, { memo, useEffect } from "react";
import { useSketchTranslation as useTranslation } from "../i18n.js";
import { CheckIcon, CloseOutlinedIcon as CloseIcon, RestartAltIcon, RotateLeftIcon, RotateRightIcon, Rotate90DegreesCwIcon, FlipIcon } from "@nodetool-ai/ui/icons";
import {
  ContextMenu,
  Divider,
  MenuItemPrimitive
} from "@nodetool-ai/ui";

interface TransformContextMenuProps {
  open: boolean;
  position: { x: number; y: number } | null;
  onClose: () => void;
  onTransformCommit?: () => void;
  onTransformCancel?: () => void;
  onTransformReset?: () => void;
  onRotate90CW?: () => void;
  onRotate90CCW?: () => void;
  onRotate180?: () => void;
  onFlipHorizontal?: () => void;
  onFlipVertical?: () => void;
}

const TransformContextMenu: React.FC<TransformContextMenuProps> = ({
  open,
  position,
  onClose,
  onTransformCommit,
  onTransformCancel,
  onTransformReset,
  onRotate90CW,
  onRotate90CCW,
  onRotate180,
  onFlipHorizontal,
  onFlipVertical
}) => {
  const { t } = useTranslation();

  useEffect(() => {
    if (!open) {
      return undefined;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };

    // Not on the dispatcher: capture phase + stopPropagation is load-bearing —
    // this menu must swallow Escape before the editor beneath it (which still
    // listens in capture phase) sees it.
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [open, onClose]);

  return (
    <ContextMenu
      open={open}
      onClose={onClose}
      position={position}
      transitionDuration={{ enter: 60, exit: 40 }}
      placement="bottom-left"
      disableRestoreFocus
      minWidth={200}
      className="sketch-transform-context-menu nt-sketch-transform-context-menu"
    >
      <div className="nt-sketch-menu-subheader" role="presentation">
        {t("i18n-next13.sketch.transform.freeTransform")}
      </div>

      <MenuItemPrimitive
        label={t("i18n-next13.sketch.actions.commit")}
        icon={<CheckIcon />}
        shortcut="Enter"
        onClick={() => {
          onTransformCommit?.();
          onClose();
        }}
      />
      <MenuItemPrimitive
        label={t("i18n-next13.sketch.actions.cancel")}
        icon={<CloseIcon />}
        shortcut="Esc"
        onClick={() => {
          onTransformCancel?.();
          onClose();
        }}
      />
      <MenuItemPrimitive
        label={t("i18n-next13.sketch.actions.reset")}
        icon={<RestartAltIcon />}
        onClick={() => {
          onTransformReset?.();
          onClose();
        }}
      />

      <Divider />

      <MenuItemPrimitive
        label={t("i18n-next13.sketch.transform.rotate180")}
        icon={<Rotate90DegreesCwIcon />}
        onClick={() => {
          onRotate180?.();
          onClose();
        }}
      />
      <MenuItemPrimitive
        label={t("i18n-next13.sketch.transform.rotate90CW")}
        icon={<RotateRightIcon />}
        onClick={() => {
          onRotate90CW?.();
          onClose();
        }}
      />
      <MenuItemPrimitive
        label={t("i18n-next13.sketch.transform.rotate90CCW")}
        icon={<RotateLeftIcon />}
        onClick={() => {
          onRotate90CCW?.();
          onClose();
        }}
      />

      <Divider />

      <MenuItemPrimitive
        label={t("i18n-next13.sketch.transform.flipHorizontal")}
        icon={<FlipIcon />}
        onClick={() => {
          onFlipHorizontal?.();
          onClose();
        }}
      />
      <MenuItemPrimitive
        label={t("i18n-next13.sketch.transform.flipVertical")}
        icon={<FlipIcon className="nt-sketch-icon-rotate-90" />}
        onClick={() => {
          onFlipVertical?.();
          onClose();
        }}
      />
    </ContextMenu>
  );
};

export default memo(TransformContextMenu);
