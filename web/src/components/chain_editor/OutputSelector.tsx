import React, { useState } from "react";
import { useTranslation } from "react-i18next";

import { Box, EditorMenu, MenuItemPrimitive, Text, activateOnKey } from "../ui_primitives";
import { AccountTreeOutlinedIcon, ExpandMoreIcon } from "@nodetool-ai/ui/icons";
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
        className="nt-web-output-selector-f683b3-sx-1"
      >
        <AccountTreeOutlinedIcon className="nt-web-output-selector-f683b3-sx-2" />
        <Text size="smaller" weight={600} className="nt-output-selector-label">
          {t("pass3_1.outputSelector.outputLabel", { output: selected?.name ?? selectedOutput })}
        </Text>
        <Text size="smaller" className="nt-output-selector-type">{selected ? formatType(selected.type) : ""}</Text>
        <ExpandMoreIcon className="nt-web-output-selector-f683b3-sx-2" />
      </Box>

      <EditorMenu
        anchorEl={anchorEl}
        open={Boolean(anchorEl)}
        onClose={() => setAnchorEl(null)}
        slotProps={{ paper: { style: { minWidth: 220 } } }}
      >
        {outputs.map((o) => (
          <MenuItemPrimitive
            key={o.name}
            label={o.name}
            secondary={formatType(o.type)}
            checkable="radio"
            checked={o.name === selectedOutput}
            onClick={() => { onSelect(o.name); setAnchorEl(null); }}
          />
        ))}
      </EditorMenu>
    </>
  );
});
