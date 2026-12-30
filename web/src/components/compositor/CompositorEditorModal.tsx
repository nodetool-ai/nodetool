/** @jsxImportSource @emotion/react */
/**
 * CompositorEditorModal — fullscreen portal wrapper around CompositorEditor.
 *
 * Edits are written live to the node props by the editor's callbacks, so there
 * is no separate save step: closing simply dismisses the modal.
 */

import React, { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import ReactDOM from "react-dom";
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";

import { CloseButton, Text } from "../ui_primitives";
import CompositorEditor, {
  type CompositorEditorProps
} from "./CompositorEditor";
import "./CompositorEditorModal.css";

interface CompositorEditorModalProps extends CompositorEditorProps {
  open: boolean;
  title?: string;
  onClose: () => void;
}

// Fullscreen portal modal: sits above MUI's modal layer (theme.zIndex.modal =
// 1300) so it covers any open dialog. Beyond the shared Z_INDEX scale.
const COMPOSITOR_MODAL_Z_INDEX = 1400;

const styles = (theme: Theme) =>
  css({
    position: "fixed",
    inset: 0,
    zIndex: COMPOSITOR_MODAL_Z_INDEX,
    display: "flex",
    flexDirection: "column",
    background: theme.vars.palette.background.default,
    ".compositor-modal-header": {
      display: "flex",
      alignItems: "center",
      gap: theme.spacing(1),
      padding: `${theme.spacing(0.5)} ${theme.spacing(1.5)}`,
      background: theme.vars.palette.background.paper,
      borderBottom: `1px solid ${theme.vars.palette.divider}`,
      minHeight: 40
    },
    ".compositor-modal-body": {
      flex: 1,
      minHeight: 0,
      display: "flex"
    }
  });

const CompositorEditorModalInner: React.FC<CompositorEditorModalProps> = ({
  open,
  title,
  onClose,
  ...editorProps
}) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const cssStyles = useMemo(() => styles(theme), [theme]);
  if (!open) return null;

  return ReactDOM.createPortal(
    <div css={cssStyles} className="compositor-modal">
      <div className="compositor-modal-header">
        <Text className="nt-web-compositor-editor-modal-baf388-sx-1">{title ?? t("screen_sketch.compositor.title")}</Text>
        <CloseButton onClick={onClose} tooltip={t("screen_sketch.compositor.closeEditor")} />
      </div>
      <div className="compositor-modal-body">
        <CompositorEditor {...editorProps} />
      </div>
    </div>,
    window.document.body
  );
};

export const CompositorEditorModal = memo(CompositorEditorModalInner);
CompositorEditorModal.displayName = "CompositorEditorModal";

export default CompositorEditorModal;
