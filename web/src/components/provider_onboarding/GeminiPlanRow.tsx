import { memo } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import CheckCircleRoundedIcon from "@mui/icons-material/CheckCircleRounded";
import ExtensionOutlinedIcon from "@mui/icons-material/ExtensionOutlined";

import {
  Caption,
  EditorButton,
  FlexColumn,
  FlexRow,
  Text,
  ICON_SIZE,
  SPACING
} from "../ui_primitives";
import { useExtensionStatus } from "../../serverState/useExtensionStatus";
import geminiColorIcon from "../../icons/providers/gemini-color.svg";
import ProviderIconFrame from "./ProviderIconFrame";

interface GeminiPlanRowProps {
  /** Opens the dialog's extension page. */
  onSetUp: () => void;
}

/**
 * Gemini on the person's Google plan. NodeTool cannot complete a Gemini
 * sign-in: it runs in the person's own gemini.google.com tab through the
 * Chrome extension, so the row leads to the extension page.
 */
const GeminiPlanRow: React.FC<GeminiPlanRowProps> = ({ onSetUp }) => {
  const { t } = useTranslation();
  const { status } = useExtensionStatus();
  const extensionConnected = status?.connected ?? false;
  const theme = useTheme();
  const name = t("batch2_7.providerOnboarding.gemini");
  return (
    <FlexRow
      component="article"
      aria-label={name}
      align="center"
      gap={SPACING.lg}
      wrap
      sx={{ p: SPACING.xl, backgroundColor: theme.vars.palette.background.paper }}
    >
      <ProviderIconFrame name={name} icon={geminiColorIcon} />
      <FlexColumn sx={{ flex: "1 1 180px", minWidth: 0 }} gap={SPACING.micro}>
        <Text>{name}</Text>
        <Caption size="small">
          {t("batch2_7.providerOnboarding.geminiTagline")}
        </Caption>
      </FlexColumn>
      <FlexRow align="center" gap={SPACING.sm} sx={{ marginLeft: "auto" }}>
        {extensionConnected ? (
          <>
            <FlexRow align="center" gap={SPACING.micro}>
              <CheckCircleRoundedIcon sx={{ fontSize: ICON_SIZE.md, color: theme.vars.palette.success.main }} />
              <Caption size="small">{t("batch2_7.providerOnboarding.extensionConnected")}</Caption>
            </FlexRow>
            <EditorButton
              density="compact"
              variant="text"
              color="inherit"
              size="small"
              onClick={onSetUp}
            >
              {t("i18n-cont-settings-01.apiKeys.manage")}
            </EditorButton>
          </>
        ) : (
          <EditorButton
            density="compact"
            variant="outlined"
            color="inherit"
            size="small"
            startIcon={<ExtensionOutlinedIcon />}
            onClick={onSetUp}
          >
            {t("i18n-next115.providerOnboarding.setUp")}
          </EditorButton>
        )}
      </FlexRow>
    </FlexRow>
  );
};

export default memo(GeminiPlanRow);
