import { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { CloseOutlinedIcon, KeyRoundedIcon, TuneRoundedIcon } from "@nodetool-ai/ui/icons";
import { useProviders } from "../../hooks/useProviders";
import { openProviderOnboarding } from "../../stores/ProviderOnboardingStore";
import {
  Text,
  EditorButton,
  ToolbarIconButton
} from "../ui_primitives";
import "./ModelSetupCallout.css";

interface ModelSetupCalloutProps {
  onDismiss: () => void;
}

/**
 * Inline call-out shown beneath a model selector in the inspector when a run
 * was blocked because the model is unset. Two messages:
 * - No provider configured → open the connect dialog.
 * - A provider exists → tell the user to pick a model in the selector above.
 */
const ModelSetupCallout: React.FC<ModelSetupCalloutProps> = ({ onDismiss }) => {
  const { t } = useTranslation();
  const { providers, isLoading, error } = useProviders();

  const noProvider = !isLoading && !error && providers.length === 0;

  const handleConnect = useCallback(() => {
    onDismiss();
    openProviderOnboarding({
      reason: t("i18n-next36.nodeEditor.modelSetupCallout.onboardingReason")
    });
  }, [onDismiss, t]);

  return (
    <div className="nt-model-setup-callout nodrag nowheel">
      <ToolbarIconButton
        className="callout-close"
        size="small"
        aria-label={t("i18n-next36.nodeEditor.modelSetupCallout.dismiss")}
        tooltip={t("i18n-next36.nodeEditor.modelSetupCallout.dismiss")}
        onClick={onDismiss}
        icon={<CloseOutlinedIcon size="xs" />}
      />
      <div className="callout-row">
        {noProvider ? (
          <KeyRoundedIcon className="callout-icon" />
        ) : (
          <TuneRoundedIcon className="callout-icon" />
        )}
        <Text size="small" className="nt-web-model-setup-callout-0d4037-sx-1">
          {noProvider
            ? t("i18n-next36.nodeEditor.modelSetupCallout.connectProvider")
            : t("i18n-next36.nodeEditor.modelSetupCallout.pickModel")}
        </Text>
      </div>
      {noProvider && (
        <EditorButton
          variant="contained"
          color="primary"
          size="small"
          startIcon={<KeyRoundedIcon />}
          onClick={handleConnect}
          className="nt-web-model-setup-callout-0d4037-sx-2"
        >
          {t("batch2_7.providerOnboarding.title")}
        </EditorButton>
      )}
    </div>
  );
};

ModelSetupCallout.displayName = "ModelSetupCallout";

export default memo(ModelSetupCallout);
