/**
 * Asks once whether to share anonymous usage statistics, never as a modal:
 * after the person's first successful run, on Cloud when Home first shows
 * the first-run starters, or after two minutes of use in a session. Showing
 * it sends an ID-less count of that, so the share who say yes is known.
 * Answering
 * either way, or ignoring it until the next reload, records that it was
 * asked, so it does not come back. Settings → Privacy changes the answer.
 */
import React, { memo, useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useProductAnalytics } from "../../hooks/useProductAnalytics";
import {
  grantProductAnalytics,
  isConsentPromptRequested,
  noteConsentPromptShown,
  subscribeConsentPrompt
} from "../../lib/analytics";
import { openSettingsTab } from "../workspace/openPageTab";
import {
  Card,
  EditorButton,
  FlexColumn,
  FlexRow,
  GAP,
  SPACING,
  Text,
  TextLink,
  Z_INDEX
} from "../ui_primitives";

const MOBILE_TOP_OFFSET = "56px";
/** Clears the workspace tab bar and top header/Set up row on desktop. */
const DESKTOP_TOP_OFFSET = "96px";

const AnalyticsConsentPrompt: React.FC = () => {
  const { t } = useTranslation();
  const { client, consent } = useProductAnalytics();
  const requested = useSyncExternalStore(
    subscribeConsentPrompt,
    isConsentPromptRequested
  );
  const [open, setOpen] = useState(false);
  const [answered, setAnswered] = useState(false);

  const due =
    requested &&
    !answered &&
    client !== null &&
    consent?.productAnalytics === "unset" &&
    consent.promptedAt === null;

  useEffect(() => {
    if (due && !open) {
      setOpen(true);
      void client?.markPrompted();
      noteConsentPromptShown();
    }
  }, [client, due, open]);

  const answer = useCallback(
    (granted: boolean) => {
      if (granted) {
        void grantProductAnalytics("prompt");
      } else {
        void client?.setConsent("productAnalytics", "denied");
      }
      setAnswered(true);
      setOpen(false);
    },
    [client]
  );

  const handleDetails = useCallback(() => {
    openSettingsTab("privacy");
  }, []);

  if (!open) {
    return null;
  }

  return (
    <Card
      role="region"
      aria-label={t("screen_shell.privacy.usageStatistics")}
      variant="elevated"
      padding="comfortable"
      sx={{
        position: "fixed",
        // Anchored top-right below the tab bar and header actions so it never
        // covers the floating Home composer's Generate button or lower-right
        // actions in Settings and guided flows. On phones it spans full width.
        left: { xs: SPACING.lg, sm: "auto" },
        right: { xs: SPACING.lg, sm: SPACING.xl },
        top: { xs: MOBILE_TOP_OFFSET, sm: DESKTOP_TOP_OFFSET },
        maxWidth: { sm: "22rem" },
        zIndex: Z_INDEX.toast
      }}
    >
      <FlexColumn gap={GAP.normal}>
        <Text size="small">
          {t("screen_shell.privacy.title")}
        </Text>
        <Text size="small" weight={400}>
          {t("screen_shell.privacy.description")}{" "}
          <TextLink asButton onClick={handleDetails}>
            {t("screen_shell.privacy.details")}
          </TextLink>
        </Text>
        <FlexRow gap={GAP.normal} justify="flex-end">
          <EditorButton
            size="small"
            variant="text"
            color="inherit"
            onClick={() => answer(false)}
          >
            {t("screen_shell.privacy.noThanks")}
          </EditorButton>
          <EditorButton size="small" variant="contained" onClick={() => answer(true)}>
            {t("screen_shell.privacy.share")}
          </EditorButton>
        </FlexRow>
      </FlexColumn>
    </Card>
  );
};

export default memo(AnalyticsConsentPrompt);
