import React, { memo } from "react";
import { ExpandMoreIcon, WarningAmberIcon } from "@nodetool-ai/ui/icons";
import { useEditorScope } from "../../editor_ui";
import {
  FlexColumn,
  FlexRow,
  Text,
  Caption,
  Tooltip,
  EditorButton,
  SPACING
} from "../../ui_primitives";
import { TOOLTIP_DESCRIPTION_DELAY } from "../../../config/constants";
import "./ModelSelectButton.css";

interface ModelSelectButtonProps {
  label: React.ReactNode;
  secondaryLabel?: string;
  subLabel?: string; // "Select model", "Select image model", etc.
  /** Why the selected model cannot run yet, such as a missing API key. */
  warning?: string;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  active?: boolean;
  disabled?: boolean;
  className?: string;
  style?: React.CSSProperties;
  tooltipTitle?: React.ReactNode;
  ref?: React.Ref<HTMLButtonElement>;
}

/**
 * The field that opens a model picker. It reads as a select: an outlined
 * field with the model name, its provider or file in secondary text, and a
 * chevron.
 */
function ModelSelectButton({
  label,
  secondaryLabel,
  subLabel,
  warning,
  onClick,
  active,
  disabled,
  className,
  style,
  tooltipTitle,
  ref
}: ModelSelectButtonProps) {
  const scope = useEditorScope();

  return (
    <Tooltip
      title={
        tooltipTitle || (
          <FlexColumn gap={SPACING.xs}>
            <Text size="small" weight={500}>
              {label}
            </Text>
            {secondaryLabel && <Caption>{secondaryLabel}</Caption>}
            {warning && (
              <Caption className="nt-web-model-select-button-ae592a-sx-1">{warning}</Caption>
            )}
            {subLabel && (
              <Caption className="nt-web-model-select-button-ae592a-sx-2">{subLabel}</Caption>
            )}
          </FlexColumn>
        )
      }
      delay={TOOLTIP_DESCRIPTION_DELAY}
      nextDelay={TOOLTIP_DESCRIPTION_DELAY}
    >
      <EditorButton
        ref={ref}
        className={`select-model-button ${className || ""} ${
          active ? "active" : ""
        }`}
        style={style}
        onClick={onClick}
        disabled={disabled}
        // Focus returns here when the picker closes on Escape. The focus
        // ring marks it; the pulsating ripple read as a text highlight.
        disableFocusRipple
        size="small"
      >
        <FlexRow
          className="model-select-button-label nt-web-model-select-button-ae592a-sx-3"
          gap={SPACING.sm}
          align="baseline"
        >
          <Text
            className="model-select-button-label-text nt-web-model-select-button-ae592a-sx-4"
            data-active={active ? "true" : "false"}
            size={scope === "inspector" ? "normal" : "small"}
            weight={active ? 500 : 400}
            truncate
          >
            {label}
          </Text>
          {secondaryLabel && (
            <Caption className="model-select-button-label-text-secondary nt-web-model-select-button-ae592a-sx-5">
              {secondaryLabel}
            </Caption>
          )}
        </FlexRow>
        {warning && (
          <WarningAmberIcon
            className="model-select-button-warning nt-web-model-select-button-ae592a-sx-6"
            titleAccess={warning}
            fontSize="small"
          />
        )}
        <ExpandMoreIcon
          fontSize="small"
          className="nt-web-model-select-button-ae592a-sx-7"
        />
      </EditorButton>
    </Tooltip>
  );
}

export default memo(ModelSelectButton);
