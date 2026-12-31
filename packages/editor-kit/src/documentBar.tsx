import { useState, useCallback, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SaveIcon, MoreVertIcon } from "@nodetool-ai/ui/icons";
import {
  EditorButton,
  EditorMenu,
  ToolbarIconButton,
  type SaveStatusValue
} from "@nodetool-ai/ui";

/** The save readout of an editor that saves on request. */
export const explicitSaveStatus = ({
  saving,
  dirty,
  failed
}: {
  saving: boolean;
  dirty: boolean;
  /** The last save failed. */
  failed: boolean;
}): SaveStatusValue => {
  if (saving) {
    return "saving";
  }
  if (dirty && failed) {
    return "error";
  }
  return dirty ? "dirty" : "saved";
};

interface DocumentSaveButtonProps {
  onSave: () => void;
  saving: boolean;
  /** Off when there is nothing to save. */
  disabled?: boolean;
  /** Defaults to "Save". */
  label?: string;
}

/** The primary action of an editor that writes back on request. */
export const DocumentSaveButton = ({
  onSave,
  saving,
  disabled = false,
  label
}: DocumentSaveButtonProps) => {
  const { t } = useTranslation();
  return (
    <EditorButton
      variant="contained"
      density="normal"
      startIcon={<SaveIcon />}
      disabled={disabled}
      loading={saving}
      onClick={onSave}
    >
      {saving
        ? t("i18n-next51.common.saving")
        : (label ?? t("i18n-next51.common.save"))}
    </EditorButton>
  );
};

interface DocumentMoreMenuProps {
  /**
   * The menu entries. Receives the close callback. Returns an array: a menu
   * takes no Fragment children.
   */
  items: (close: () => void) => ReactNode[];
}

/** The ⋮ menu at the end of the Actions slot. */
export const DocumentMoreMenu = ({ items }: DocumentMoreMenuProps) => {
  const { t } = useTranslation();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = useCallback(() => setAnchor(null), []);
  return (
    <>
      <ToolbarIconButton
        icon={<MoreVertIcon />}
        tooltip={t("i18n-next103.documentBar.moreActions")}
        onClick={(event) => setAnchor(event.currentTarget)}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
      />
      <EditorMenu anchorEl={anchor} open={!!anchor} onClose={close}>
        {items(close)}
      </EditorMenu>
    </>
  );
};
