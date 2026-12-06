/**
 * A conversation's card on the start page's recent list, beside the
 * project's documents. Opening it opens the chat as a tab, the way the Chats
 * panel does; the panel keeps the full list.
 */

import { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";

import {
  Box,
  Caption,
  Card,
  FlexColumn,
  FlexRow,
  Label,
  SPACING
} from "../ui_primitives";
import { START_CARD_SX } from "./StartSection";
import { TYPE_COLOR, TYPE_GLYPH } from "../workspace/tabTypeIdentity";
import type { Thread } from "../../stores/ApiTypes";
import { relativeTime } from "../../utils/formatDateAndTime";

const RELATIVE_TIME_UNITS: Record<string, Intl.RelativeTimeFormatUnit> = {
  sec: "second",
  min: "minute",
  hour: "hour",
  day: "day",
  week: "week",
  month: "month",
  year: "year"
};

const localizeRelativeTime = (
  date: Date | string,
  locale: string,
  justNowLabel: string
): string => {
  const formatted = relativeTime(date);
  if (formatted === "just now") {
    return justNowLabel;
  }

  const match = /^(\d+) (sec|min|hour|day|week|month|year)s? ago$/.exec(
    formatted
  );
  if (!match) {
    return formatted;
  }

  const unit = RELATIVE_TIME_UNITS[match[2]];
  if (!unit) {
    return formatted;
  }

  return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(
    -Number(match[1]),
    unit
  );
};

export const chatTitle = (thread: Thread, fallbackTitle: string): string =>
  thread.title?.trim() || fallbackTitle;

interface RecentChatCardProps {
  thread: Thread;
  onOpen: (thread: Thread) => void;
}

export const RecentChatCard = memo(function RecentChatCard({
  thread,
  onOpen
}: RecentChatCardProps) {
  const { i18n, t } = useTranslation();
  const handleOpen = useCallback(() => onOpen(thread), [onOpen, thread]);
  const title = chatTitle(thread, t("pass3_35.recentChats.newChat"));

  return (
    <Card
      variant="outlined"
      padding="none"
      radius="lg"
      clickable
      onClick={handleOpen}
      aria-label={title}
      sx={START_CARD_SX}
    >
      <FlexColumn gap={SPACING.sm} sx={{ p: SPACING.md }}>
        <FlexRow align="center" gap={SPACING.md} sx={{ minWidth: 0 }}>
          <Box component="span" aria-hidden sx={{ color: TYPE_COLOR.chat }}>
            {TYPE_GLYPH.chat}
          </Box>
          <Label
            title={title}
            sx={{
              flex: 1,
              minWidth: 0,
              mb: 0,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap"
            }}
          >
            {title}
          </Label>
        </FlexRow>
        <Caption color="secondary">
          {t("pass3_35.recentChats.active", {
            time: localizeRelativeTime(
              thread.updated_at,
              i18n.resolvedLanguage ?? i18n.language,
              t("pass3_35.recentChats.justNow")
            )
          })}
        </Caption>
      </FlexColumn>
    </Card>
  );
});
