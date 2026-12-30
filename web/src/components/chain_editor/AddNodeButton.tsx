import React from "react";
import { useTranslation } from "react-i18next";
import { EditorButton } from "../editor_ui";
import { ToolbarIconButton, Box, FlexColumn } from "../ui_primitives";
import { AddOutlinedIcon as AddIcon } from "@nodetool-ai/ui/icons";
import "./AddNodeButton.css";

interface AddNodeButtonProps {
  onClick: () => void;
  isHero?: boolean;
}

export const AddNodeButton: React.FC<AddNodeButtonProps> = ({ onClick, isHero = false }) => {
  const { t } = useTranslation();

  if (isHero) {
    return (
      <EditorButton
        variant="contained"
        startIcon={<AddIcon />}
        onClick={onClick}
        className="nt-web-add-node-button-b54d70-sx-1"
      >
        {t("pass3_0.chainEditor.addNode.addFirstNode")}
      </EditorButton>
    );
  }

  return (
    <FlexColumn align="center" className="nt-web-add-node-button-b54d70-sx-2">
      <Box className="nt-web-add-node-button-b54d70-sx-3" />
      <ToolbarIconButton
        size="small"
        ariaLabel={t("pass3_0.chainEditor.addNode.addNode")}
        tooltip={t("pass3_0.chainEditor.addNode.addNode")}
        onClick={onClick}
        icon={<AddIcon className="nt-web-add-node-button-b54d70-sx-5" />}
        className="nt-web-add-node-button-b54d70-sx-4"
      />
      <Box className="nt-web-add-node-button-b54d70-sx-3" />
    </FlexColumn>
  );
};
