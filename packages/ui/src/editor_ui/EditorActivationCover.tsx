/**
 * EditorActivationCover
 *
 * Transparent layer over an idle code editor on the canvas. It carries no
 * nodrag/nowheel class, so pans, pinches, and node drags pass to React Flow.
 * A click hands the point to the owner, which focuses the editor there.
 */

import { memo, useCallback, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";

export interface EditorActivationCoverProps {
  onActivate: (clientX: number, clientY: number) => void;
}

export function EditorActivationCover({
  onActivate
}: EditorActivationCoverProps) {
  const { t } = useTranslation();
  const handleClick = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      event.stopPropagation();
      onActivate(event.clientX, event.clientY);
    },
    [onActivate]
  );

  return (
    <div
      className="nt-editor-activation-cover editor-activation-cover"
      aria-hidden
      aria-label={t("i18n-next60.editorUi.activationCover.activateEditor")}
      onClick={handleClick}
    />
  );
}

export default memo(EditorActivationCover);
