/**
 * ClipTransformContextMenu — right-click quick transform actions for a
 * timeline clip. Mirrors the sketch editor's TransformContextMenu (rotate /
 * flip / reset) using the shared `ui_primitives` menu components.
 *
 * @module timeline/preview/ClipTransformContextMenu
 */

import React, { memo, useEffect } from "react";
import "../../styles/transportPreview.css";
import { useTranslation } from "react-i18next";
import { RestartAltIcon, RotateLeftIcon, RotateRightIcon, Rotate90DegreesCwIcon, FlipIcon } from "@nodetool-ai/ui/icons";

import {
  ContextMenu,
  Divider,
  MenuItemPrimitive
} from "@nodetool-ai/ui";

interface ClipTransformContextMenuProps {
  open: boolean;
  position: { x: number; y: number } | null;
  onClose: () => void;
  onReset: () => void;
  onRotate90CW: () => void;
  onRotate90CCW: () => void;
  onRotate180: () => void;
  onFlipHorizontal: () => void;
  onFlipVertical: () => void;
}

const ClipTransformContextMenu: React.FC<ClipTransformContextMenuProps> = ({
  open,
  position,
  onClose,
  onReset,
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

  const run = (fn: () => void) => () => {
    fn();
    onClose();
  };

  return (
    <ContextMenu
      open={open}
      onClose={onClose}
      position={position}
      transitionDuration={{ enter: 60, exit: 40 }}
      placement="bottom-left"
      disableRestoreFocus
      minWidth={200}
      className="nt-timeline-transform-menu"
    >
      <div className="nt-timeline-menu-subheader" role="presentation">
        {t("i18n-next79.clipTransform.transform")}
      </div>

      <MenuItemPrimitive
        label={t("i18n-next79.clipTransform.reset")}
        icon={<RestartAltIcon />}
        shortcut="."
        onClick={run(onReset)}
      />

      <Divider />

      <MenuItemPrimitive
        label={t("i18n-next79.clipTransform.rotate180")}
        icon={<Rotate90DegreesCwIcon />}
        onClick={run(onRotate180)}
      />
      <MenuItemPrimitive
        label={t("i18n-next79.clipTransform.rotate90CW")}
        icon={<RotateRightIcon />}
        onClick={run(onRotate90CW)}
      />
      <MenuItemPrimitive
        label={t("i18n-next79.clipTransform.rotate90CCW")}
        icon={<RotateLeftIcon />}
        onClick={run(onRotate90CCW)}
      />

      <Divider />

      <MenuItemPrimitive
        label={t("i18n-next79.clipTransform.flipHorizontal")}
        icon={<FlipIcon />}
        onClick={run(onFlipHorizontal)}
      />
      <MenuItemPrimitive
        label={t("i18n-next79.clipTransform.flipVertical")}
        icon={<FlipIcon className="nt-timeline-flip-vertical-icon" />}
        onClick={run(onFlipVertical)}
      />
    </ContextMenu>
  );
};

export { ClipTransformContextMenu };
export default memo(ClipTransformContextMenu);
