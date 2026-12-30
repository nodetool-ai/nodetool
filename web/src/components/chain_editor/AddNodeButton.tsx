/** @jsxImportSource @emotion/react */
import React from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import { EditorButton } from "../editor_ui";
import { ToolbarIconButton, Box } from "../ui_primitives";
import { AddOutlinedIcon as AddIcon } from "@nodetool-ai/ui/icons";
import { FlexColumn } from "../ui_primitives";
import "./AddNodeButton.css";

interface AddNodeButtonProps {
  onClick: () => void;
  isHero?: boolean;
}

export const AddNodeButton: React.FC<AddNodeButtonProps> = ({ onClick, isHero = false }) => {
  const theme = useTheme();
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
      <Box sx={{ backgroundColor: theme.vars.palette.divider }} className="nt-web-add-node-button-b54d70-sx-3" />
      <ToolbarIconButton
        size="small"
        ariaLabel={t("pass3_0.chainEditor.addNode.addNode")}
        tooltip={t("pass3_0.chainEditor.addNode.addNode")}
        onClick={onClick}
        icon={<AddIcon sx={{ color: theme.vars.palette.primary.main }} className="nt-web-add-node-button-b54d70-sx-5" />}
        sx={{ border: `1.5px solid ${theme.vars.palette.divider}`, backgroundColor: theme.vars.palette.background.paper, "&:hover": {
            borderColor: theme.vars.palette.primary.main,
            backgroundColor: `${theme.vars.palette.primary.main}12`,
          } }} className="nt-web-add-node-button-b54d70-sx-4"
      />
      <Box sx={{ backgroundColor: theme.vars.palette.divider }} className="nt-web-add-node-button-b54d70-sx-3" />
    </FlexColumn>
  );
};
