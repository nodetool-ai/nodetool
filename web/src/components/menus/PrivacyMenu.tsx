import React, { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import type { AnalyticsClientType } from "@nodetool-ai/analytics";
import { useProductAnalytics } from "../../hooks/useProductAnalytics";
import { grantProductAnalytics, resolveWebClientType } from "../../lib/analytics";
import { Box, Caption, Card, CodeBlock, Divider, EditorButton, FlexColumn, GAP, LabeledSwitch, Text } from "../ui_primitives";
import "./PrivacyMenu.css";

const BulletList: React.FC<{ items: readonly string[] }> = ({ items }) => (
  <Box component="ul" className="nt-web-privacy-menu-7ba192-sx-1">
    {items.map((item) => (
      <Box component="li" key={item} className="nt-web-privacy-menu-7ba192-sx-2">
        <Text size="small" color="secondary">{item}</Text>
      </Box>
    ))}
  </Box>
);

/** Settings → Privacy: analytics consent and the exact events sent. */
const PrivacyMenu: React.FC = () => {
  const { t } = useTranslation();
  const { client, consent, recentEvents } = useProductAnalytics();
  const enabled = consent?.productAnalytics === "granted";

  const handleToggle = useCallback(
    (checked: boolean) => {
      if (checked) {
        void grantProductAnalytics("settings");
      } else {
        void client?.setConsent("productAnalytics", "denied");
      }
    },
    [client]
  );

  const handleResetId = useCallback(() => {
    void client?.resetIdentity();
  }, [client]);

  return (
    <Box>
      <Text
        size="big"
        component="h3"
        className="settings-heading"
        id="product-analytics"
      >
        {t("screens4_6.settings.sidebar.items.productAnalytics")}
      </Text>
      <div className="settings-section">
        {client ? (
          <FlexColumn gap={GAP.comfortable}>
            <LabeledSwitch
              id="product-analytics-switch"
              label={t("i18n-cont-settings-01.privacy.shareAnalytics")}
              description={t("i18n-cont-settings-01.privacy.shareAnalyticsDescription", {
                client: t(`i18n-cont-settings-01.privacy.clients.${resolveWebClientType()}` as `i18n-cont-settings-01.privacy.clients.${AnalyticsClientType}`)
              })}
              checked={enabled}
              onChange={handleToggle}
            />
            <Caption color="secondary">
              {t("i18n-cont-settings-01.privacy.disableDescription")}
            </Caption>
          </FlexColumn>
        ) : (
          <Caption color="secondary">
            {t("i18n-cont-settings-01.privacy.unavailable")}
          </Caption>
        )}
      </div>

      <Text
        size="big"
        component="h3"
        className="settings-heading"
        id="what-is-collected"
      >
        {t("i18n-cont-settings-01.privacy.collectedTitle")}
      </Text>
      <div className="settings-section">
        <Card variant="outlined" padding="normal">
          <FlexColumn gap={GAP.comfortable}>
            <FlexColumn gap={GAP.compact}>
              <Text size="small" weight={600}>
                {t("i18n-cont-settings-01.privacy.whenEnabled")}
              </Text>
              <BulletList items={t("screens4_5.privacy.collectedItems", { returnObjects: true }) as string[]} />
            </FlexColumn>
            <Divider />
            <FlexColumn gap={GAP.compact}>
              <Text size="small" weight={600}>
                {t("i18n-cont-settings-01.privacy.never")}
              </Text>
              <BulletList items={t("screens4_5.privacy.neverCollectedItems", { returnObjects: true }) as string[]} />
            </FlexColumn>
            <Divider />
            <Caption color="secondary">
              {t("i18n-cont-settings-01.privacy.retention")}
            </Caption>
          </FlexColumn>
        </Card>
      </div>

      <Text
        size="big"
        component="h3"
        className="settings-heading"
        id="diagnostics"
      >
        {t("i18n-cont-settings-01.privacy.diagnosticsTitle")}
      </Text>
      <div className="settings-section">
        <Text size="small" color="secondary">
          {t("i18n-cont-settings-01.privacy.diagnosticsDescription")}
        </Text>
      </div>

      <Text
        size="big"
        component="h3"
        className="settings-heading"
        id="recent-events"
      >
        {t("i18n-cont-settings-01.privacy.recentEventsTitle")}
      </Text>
      <div className="settings-section">
        <Card variant="outlined" padding="normal">
          <FlexColumn gap={GAP.comfortable}>
            {recentEvents.length > 0 ? (
              <CodeBlock language="json" copyable maxHeight="24rem">
                {JSON.stringify(recentEvents, null, 2)}
              </CodeBlock>
            ) : (
              <Caption color="secondary">
                {enabled
                  ? t("i18n-cont-settings-01.privacy.noRecentEvents")
                  : t("i18n-cont-settings-01.privacy.analyticsOff")}
              </Caption>
            )}
            {enabled && (
              <Box>
                <EditorButton
                  size="small"
                  variant="outlined"
                  color="inherit"
                  onClick={handleResetId}
                >
                  {t("i18n-cont-settings-01.privacy.resetAnonymousId")}
                </EditorButton>
              </Box>
            )}
          </FlexColumn>
        </Card>
      </div>
    </Box>
  );
};

export default memo(PrivacyMenu);
