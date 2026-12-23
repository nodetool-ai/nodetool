/**
 * The Share button of a document bar. It opens the share dialog of the
 * document, which is where the owner invites people and makes links.
 */
import React, { memo, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import PersonAddAltOutlinedIcon from "@mui/icons-material/PersonAddAltOutlined";
import { ToolbarIconButton } from "../ui_primitives";
import type { ShareTarget } from "./ShareDocumentDialog";

// Loaded on the first click: most open documents are never shared.
const ShareDocumentDialog = React.lazy(() => import("./ShareDocumentDialog"));

interface DocumentShareButtonProps {
  target: ShareTarget;
}

const DocumentShareButton = ({ target }: DocumentShareButtonProps) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <ToolbarIconButton
        icon={<PersonAddAltOutlinedIcon />}
        tooltip={t("shareDocument.shareAction")}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      />
      {open && (
        <React.Suspense fallback={null}>
          <ShareDocumentDialog open onClose={close} target={target} />
        </React.Suspense>
      )}
    </>
  );
};

export default memo(DocumentShareButton);
