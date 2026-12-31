import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import { KeyRoundedIcon } from "@nodetool-ai/ui/icons";
import { AlertBanner, EditorButton } from "../../ui_primitives";
import "./ModeProviderSetupBanner.css";

interface ModeProviderSetupBannerProps {
  reason: string;
  onConnect: () => void;
}

/**
 * Inline callout shown in the composer when the selected mode has no
 * configured provider behind it. Offers the provider-onboarding dialog so the
 * user can connect a provider and add an API key without leaving the chat.
 */
const ModeProviderSetupBanner: React.FC<ModeProviderSetupBannerProps> = ({
  reason,
  onConnect
}) => {
  const { t } = useTranslation();
  return (
    <AlertBanner
      severity="info"
      compact
      icon={<KeyRoundedIcon fontSize="small" />}
      action={
        <EditorButton
          variant="outlined"
          color="primary"
          size="small"
          onClick={onConnect}
          className="nt-web-mode-provider-setup-banner-f64e39-sx-2"
        >
          {t("i18n-next18.chat.composer.connectProvider")}
        </EditorButton>
      }
      className="nt-web-mode-provider-setup-banner-f64e39-sx-1"
    >
      {reason}
    </AlertBanner>
  );
};

export default memo(ModeProviderSetupBanner);
