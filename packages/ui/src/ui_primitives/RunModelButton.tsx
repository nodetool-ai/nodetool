/**
 * RunModelButton
 *
 * Bottom-right primary action used by ContentCardBody and editing-node
 * bodies. Pure presentational primitive styled via `@layer nt.components`.
 *
 * For full-workflow run/stop controls, use `RunWorkflowButton` instead.
 */

import { forwardRef, memo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { PlayArrowIcon } from "../icons.js";
import { ButtonSpinner } from "./ButtonSpinner.js";
import { editorClassNames, cn } from "../editor_ui/editorUtils.js";

export interface RunModelButtonProps {
  /** Label shown next to the icon */
  label?: string;
  /** True while a single-node run is in flight */
  isRunning?: boolean;
  /** Disabled (overrides running visual when set) */
  disabled?: boolean;
  /** Click handler — call sites trigger the actual single-node run */
  onClick: () => void;
  className?: string;
}

const RunModelButtonInner = forwardRef<
  HTMLButtonElement,
  RunModelButtonProps
>(({ label, isRunning = false, disabled = false, onClick, className }, ref) => {
  const { t } = useTranslation();
  const resolvedLabel = label ?? t("i18n-next95.runModelButton.label");

  const handleClick = useCallback(() => {
    if (disabled || isRunning) {
      return;
    }
    onClick();
  }, [disabled, isRunning, onClick]);

  return (
    <button
      ref={ref}
      type="button"
      className={cn(
        "nt-run-model-btn",
        isRunning && "nt-run-model-btn--running",
        "run-model-button",
        editorClassNames.nodrag,
        isRunning && "running",
        className
      )}
      onClick={handleClick}
      disabled={disabled}
      aria-busy={isRunning || undefined}
      aria-label={resolvedLabel}
    >
      <span className="nt-run-model-btn-icon">
        {isRunning ? <ButtonSpinner /> : <PlayArrowIcon />}
      </span>
      {resolvedLabel}
    </button>
  );
});

RunModelButtonInner.displayName = "RunModelButtonInner";

export const RunModelButton = memo(RunModelButtonInner);
RunModelButton.displayName = "RunModelButton";

export default RunModelButton;
