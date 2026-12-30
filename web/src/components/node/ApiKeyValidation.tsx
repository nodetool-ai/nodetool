import React, { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text, EditorButton } from "../ui_primitives";
import { useApiKeyValidation } from "../../hooks/useApiKeyValidation";
import {
  getRequiredSecretKeyForNamespace,
  getSettingsKeyForGateKey
} from "../../utils/nodeProvider";
import { openProviderOnboarding } from "../../stores/ProviderOnboardingStore";
import { isString } from "../../utils/typePredicates";
import "./ApiKeyValidation.css";

interface ApiKeyValidationProps {
  nodeNamespace: string;
}

const ApiKeyValidation: React.FC<ApiKeyValidationProps> = React.memo(
  ({ nodeNamespace }) => {
    const { t } = useTranslation();
    const missingAPIKey = useApiKeyValidation(nodeNamespace);

    const handleConnectProvider = useCallback(() => {
      const gateKey = getRequiredSecretKeyForNamespace(nodeNamespace);
      openProviderOnboarding({
        highlightSecretKey: gateKey
          ? getSettingsKeyForGateKey(gateKey)
          : undefined,
        reason: t("i18n-next61.apiKeyValidation.connectReason")
      });
    }, [nodeNamespace, t]);

    const content = useMemo(() => {
      if (!missingAPIKey || !isString(missingAPIKey)) {return null;}

      return (
        <>
          <Text
            className="node-status nt-web-api-key-validation-bb0d82-sx-1"
            size="smaller"
           
          >
            {t("i18n-next61.apiKeyValidation.missing", {
              key: String(missingAPIKey)
            })}
          </Text>
          <EditorButton
            className="api-key-button nt-web-api-key-validation-bb0d82-sx-2"
            variant="contained"
            color="primary"
            size="small"
            onClick={handleConnectProvider}
            sx={{ color: "var(--palette-grey-1000)" }}
          >
            {t("i18n-next61.apiKeyValidation.connectProvider")}
          </EditorButton>
        </>
      );
    }, [missingAPIKey, handleConnectProvider, t]);

    return content;
  }
);

ApiKeyValidation.displayName = "ApiKeyValidation";

export default ApiKeyValidation;
