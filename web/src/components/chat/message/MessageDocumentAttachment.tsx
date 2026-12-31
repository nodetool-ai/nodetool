/**
 * MessageDocumentAttachment — the card a chat message shows for an attached
 * file that is not media (a PDF, a Word or spreadsheet file).
 *
 * A type icon on a tinted tile, the file name, and a "PDF · 1.4 MB" detail
 * line. Clicking opens the file in a new tab once its URL is known.
 */

import React, { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { type IconComponent as SvgIconComponent, DescriptionOutlinedIcon, InsertDriveFileOutlinedIcon, PictureAsPdfOutlinedIcon, SlideshowOutlinedIcon, TableChartOutlinedIcon } from "@nodetool-ai/ui/icons";
import {
  chatAttachmentDetail,
  describeChatAttachment,
  type MessageDocumentContent
} from "@nodetool-ai/protocol";

import { Caption, FlexColumn, FlexRow, GAP, TruncatedText } from "../../ui_primitives";
import { useResolvedMediaUri } from "../../../hooks/useResolvedMediaUri";
import "./MessageDocumentAttachment.css";

type IconTone = "error" | "info" | "success" | "warning" | "neutral";

const TYPE_VISUALS: Record<string, { Icon: SvgIconComponent; tone: IconTone }> = {
  PDF: { Icon: PictureAsPdfOutlinedIcon, tone: "error" },
  DOC: { Icon: DescriptionOutlinedIcon, tone: "info" },
  DOCX: { Icon: DescriptionOutlinedIcon, tone: "info" },
  PAGES: { Icon: DescriptionOutlinedIcon, tone: "info" },
  RTF: { Icon: DescriptionOutlinedIcon, tone: "info" },
  TXT: { Icon: DescriptionOutlinedIcon, tone: "neutral" },
  MD: { Icon: DescriptionOutlinedIcon, tone: "neutral" },
  XLS: { Icon: TableChartOutlinedIcon, tone: "success" },
  XLSX: { Icon: TableChartOutlinedIcon, tone: "success" },
  CSV: { Icon: TableChartOutlinedIcon, tone: "success" },
  NUMBERS: { Icon: TableChartOutlinedIcon, tone: "success" },
  PPT: { Icon: SlideshowOutlinedIcon, tone: "warning" },
  PPTX: { Icon: SlideshowOutlinedIcon, tone: "warning" },
  KEY: { Icon: SlideshowOutlinedIcon, tone: "warning" }
};

const FALLBACK_VISUAL = { Icon: InsertDriveFileOutlinedIcon, tone: "neutral" as const };

/**
 * A browser refuses to navigate a new tab to a `data:` URL, so an inline file
 * opens through a blob URL. The blob is released once the tab has had time to
 * load it.
 */
const BLOB_URL_LIFETIME_MS = 60_000;

const openInNewTab = (url: string): void => {
  if (!url.startsWith("data:")) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  const comma = url.indexOf(",");
  const header = url.slice(5, comma);
  const mime = header.split(";")[0] || "application/octet-stream";
  const payload = url.slice(comma + 1);
  const bytes = header.includes(";base64")
    ? Uint8Array.from(atob(payload), (char) => char.charCodeAt(0))
    : new TextEncoder().encode(decodeURIComponent(payload));
  const blobUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
  window.open(blobUrl, "_blank", "noopener,noreferrer");
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), BLOB_URL_LIFETIME_MS);
};

interface MessageDocumentAttachmentProps {
  document: MessageDocumentContent["document"];
}

export const MessageDocumentAttachment: React.FC<MessageDocumentAttachmentProps> = ({
  document
}) => {
  const { t } = useTranslation();
  const url = useResolvedMediaUri(document);
  const info = useMemo(() => describeChatAttachment(document), [document]);
  const name = info.name || t("i18n-next54.message.document");
  const detail = chatAttachmentDetail(info);
  const { Icon, tone } = TYPE_VISUALS[info.typeLabel] ?? FALLBACK_VISUAL;

  const handleOpen = useCallback(() => {
    if (url) {
      openInNewTab(url);
    }
  }, [url]);

  return (
    <button
      type="button"
      disabled={!url}
      onClick={handleOpen}
      title={name}
      data-testid="message-document-attachment"
      className="nt-message-doc-attachment"
    >
      <FlexRow gap={GAP.comfortable} align="center" className="nt-web-message-document-attachment-6f9fcf-sx-1">
        <FlexRow
          align="center"
          justify="center"
          aria-hidden
          data-tone={tone}
          className="nt-message-doc-icon-tile"
        >
          <Icon className="nt-web-message-document-attachment-6f9fcf-sx-2" />
        </FlexRow>
        <FlexColumn gap={GAP.micro} className="nt-web-message-document-attachment-6f9fcf-sx-3">
          <TruncatedText variant="body2">{name}</TruncatedText>
          {detail ? <Caption color="muted">{detail}</Caption> : null}
        </FlexColumn>
      </FlexRow>
    </button>
  );
};

MessageDocumentAttachment.displayName = "MessageDocumentAttachment";
