import type { CSSProperties, Ref } from "react";
import { useTranslation } from "react-i18next";
import { StopIcon } from "@nodetool-ai/ui/icons";
import { ToolbarIconButton } from "../../ui_primitives";
import { SEND_BUTTON_SIZE } from "./MediaChatComposer.styles";
import "./StopGenerationButton.css";

interface StopGenerationButtonProps {
  onClick: () => void;
  ref?: Ref<HTMLButtonElement>;
}

const BUTTON_SIZE_STYLE = {
  "--nt-send-button-size": `${SEND_BUTTON_SIZE}px`
} as CSSProperties;

export function StopGenerationButton({
  onClick,
  ref
}: StopGenerationButtonProps) {
  const { t } = useTranslation();
  return (
    <ToolbarIconButton
      ref={ref}
      icon={<StopIcon fontSize="small" />}
      tooltip={t("i18n-next22.chat.composer.stopGeneration")}
      onClick={onClick}
      nodrag={false}
      className="stop-generation-button"
      style={BUTTON_SIZE_STYLE}
    />
  );
}
