/** @jsxImportSource @emotion/react */
import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";

import { Box, EditorMenu, EditorMenuItem, ListItemIcon, ListItemText, activateOnKey } from "../ui_primitives";
import { AccountTreeOutlinedIcon, CheckIcon, ExpandMoreIcon } from "@nodetool-ai/ui/icons";
import { Text } from "../ui_primitives";
import type { OutputSlot } from "../../stores/ApiTypes";
import "./OutputSelector.css";

interface OutputSelectorProps {
  outputs: OutputSlot[];
  selectedOutput: string;
  onSelect: (name: string) => void;
}

function formatType(type: { type: string; type_args: Array<{ type: string }> }): string {
  if (type.type_args.length > 0) return `${type.type}[${type.type_args.map((a) => a.type).join(", ")}]`;
  return type.type;
}

export const OutputSelector: React.FC<OutputSelectorProps> = React.memo(function OutputSelector({ outputs, selectedOutput, onSelect }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const [anchorEl, setAnchorEl] = useState<null | HTMLElement>(null);
  const selected = outputs.find((o) => o.name === selectedOutput);

  if (outputs.length <= 1) return null;

  return (
    <>
      <Box
        onClick={(e) => setAnchorEl(e.currentTarget)}
        onKeyDown={activateOnKey<HTMLDivElement>((e) =>
          setAnchorEl(e.currentTarget)
        )}
        role="button"
        tabIndex={0}
        aria-haspopup="menu"
        aria-expanded={Boolean(anchorEl)}
        aria-label={t("pass3_1.outputSelector.selectOutput")}
        sx={{ border: `1px solid ${theme.vars.palette.primary.main}30`, backgroundColor: `${theme.vars.palette.primary.main}12`, "&:hover": { backgroundColor: `${theme.vars.palette.primary.main}20` } }} className="nt-web-output-selector-f683b3-sx-1"
      >
        <AccountTreeOutlinedIcon sx={{ color: theme.vars.palette.primary.main }} className="nt-web-output-selector-f683b3-sx-2" />
        <Text size="smaller" weight={600} sx={{ color: theme.vars.palette.primary.main }}>
          {t("pass3_1.outputSelector.outputLabel", { output: selected?.name ?? selectedOutput })}
        </Text>
        <Text size="smaller" sx={{ color: `${theme.vars.palette.primary.main}99` }}>{selected ? formatType(selected.type) : ""}</Text>
        <ExpandMoreIcon sx={{ color: theme.vars.palette.primary.main }} className="nt-web-output-selector-f683b3-sx-2" />
      </Box>

      <EditorMenu
        anchorEl={anchorEl}
        open={Boolean(anchorEl)}
        onClose={() => setAnchorEl(null)}
        paperSx={{ minWidth: 220 }}
      >
        {outputs.map((o) => (
          <EditorMenuItem
            key={o.name}
            selected={o.name === selectedOutput}
            onClick={() => { onSelect(o.name); setAnchorEl(null); }}
          >
            <ListItemText
              primary={o.name}
              secondary={formatType(o.type)}
            />
            {o.name === selectedOutput && (
              <ListItemIcon>
                <CheckIcon />
              </ListItemIcon>
            )}
          </EditorMenuItem>
        ))}
      </EditorMenu>
    </>
  );
});
