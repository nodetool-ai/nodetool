import React, { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text, EditorButton, FlexColumn, SPACING } from "../ui_primitives";
import { openSettingsTab } from "../workspace/openPageTab";
import { useRequiredSettings } from "../../hooks/useRequiredSettings";
import "./RequiredSettingsWarning.css";

interface RequiredSettingsWarningProps {
  nodeType: string;
}

const RequiredSettingsWarning: React.FC<RequiredSettingsWarningProps> = React.memo(
  ({ nodeType }) => {
    const { t } = useTranslation();
    const missingSettings = useRequiredSettings(nodeType);

    const handleOpenSettings = useCallback(() => {
      openSettingsTab("providers");
    }, []);

    const content = useMemo(() => {
      if (missingSettings.length === 0) {
        return null;
      }

      const settingsList = missingSettings.join(", ");
      const message = t("i18n-next61.requiredSettingsWarning.required", {
        count: missingSettings.length,
        settings: settingsList
      });

      return (
        <FlexColumn gap={SPACING.xs} className="nt-web-required-settings-warning-04f64d-sx-1">
          <Text
            className="node-status required-settings-warning nt-web-required-settings-warning-04f64d-sx-2"
            size="smaller"
           
          >
            {message}
          </Text>
          <EditorButton
            className="required-settings-button nt-web-required-settings-warning-04f64d-sx-3"
            variant="text"
            color="warning"
            onClick={handleOpenSettings}
           
          >
            {t("i18n-next61.requiredSettingsWarning.configure")}
          </EditorButton>
        </FlexColumn>
      );
    }, [missingSettings, handleOpenSettings, t]);

    return content;
  }
);

RequiredSettingsWarning.displayName = "RequiredSettingsWarning";

export default RequiredSettingsWarning;
