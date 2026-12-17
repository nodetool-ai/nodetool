import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import KeyRoundedIcon from "@mui/icons-material/KeyRounded";
import { AlertBanner, EditorButton, SPACING } from "../../ui_primitives";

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
  const theme = useTheme();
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
          sx={{ whiteSpace: "nowrap" }}
        >
          {t("i18n-next18.chat.composer.connectProvider")}
        </EditorButton>
      }
      sx={{
        mx: 1,
        mb: 0.5,
        alignItems: "center",
        // A phone has no room for the button beside the reason: the button
        // drops to its own line instead of wrapping word by word.
        [theme.breakpoints.down("sm")]: {
          flexWrap: "wrap",
          "& .MuiAlert-message": { flex: "1 1 0", minWidth: 0 },
          "& .MuiAlert-action": {
            flexBasis: "100%",
            justifyContent: "flex-end",
            ml: 0,
            pt: 0,
            pb: SPACING.xs
          }
        }
      }}
    >
      {reason}
    </AlertBanner>
  );
};

export default memo(ModeProviderSetupBanner);
