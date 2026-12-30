/**
 * Chrome extension connection and version-mismatch alerts for extension-backed
 * media providers. Shared across Home, Create, Chat and editor assistants via
 * `PromptBar`.
 */
import { memo } from "react";
import { useTranslation } from "react-i18next";
import { ExtensionOutlinedIcon } from "@nodetool-ai/ui/icons";

import { AlertBanner, EditorButton } from "../../ui_primitives";
import {
  resolveExtensionVersionMismatch,
  useExtensionStatus
} from "../../../serverState/useExtensionStatus";
import { isElectron, isLocalhost } from "../../../lib/env";
import {
  isChromeExtensionProvider,
  openBrowserExtensionSettings
} from "../../../lib/chromeExtensionProvider";
import "./PromptExtensionBanner.css";

export function usePromptExtensionAlerts(selectedProvider: string | null) {
  const needsExtensionCheck =
    (isLocalhost || isElectron) && isChromeExtensionProvider(selectedProvider);
  const { status: extensionStatus, isLoading: extensionLoading } =
    useExtensionStatus(needsExtensionCheck);
  const needsExtension =
    needsExtensionCheck &&
    !extensionLoading &&
    extensionStatus !== undefined &&
    !extensionStatus.connected;
  const extensionMismatch =
    needsExtensionCheck && !extensionLoading
      ? resolveExtensionVersionMismatch(extensionStatus)
      : null;

  return {
    extensionStatus,
    needsExtension,
    extensionMismatch,
    hasBanner: needsExtension || extensionMismatch !== null
  };
}

interface PromptExtensionBannerProps {
  extensionStatus: ReturnType<typeof useExtensionStatus>["status"];
  needsExtension: boolean;
  extensionMismatch: ReturnType<typeof resolveExtensionVersionMismatch>;
}

const PromptExtensionBanner = ({
  extensionStatus,
  needsExtension,
  extensionMismatch
}: PromptExtensionBannerProps) => {
  const { t } = useTranslation();

  return (
    <>
      {needsExtension && (
        <AlertBanner
          severity="warning"
          compact
          icon={<ExtensionOutlinedIcon fontSize="small" />}
          action={
            <EditorButton
              variant="outlined"
              color="inherit"
              size="small"
              onClick={openBrowserExtensionSettings}
            >
              {t("screens4_6.settings.sidebar.items.browserExtension")}
            </EditorButton>
          }
          className="nt-web-prompt-extension-banner-f0ea7b-sx-1"
        >
          {t("i18n-next7.chromeExtension.notConnected")}
        </AlertBanner>
      )}
      {extensionMismatch !== null && (
        <AlertBanner
          severity="warning"
          compact
          icon={<ExtensionOutlinedIcon fontSize="small" />}
          action={
            <EditorButton
              variant="outlined"
              color="inherit"
              size="small"
              onClick={openBrowserExtensionSettings}
            >
              {extensionMismatch === "host_outdated"
                ? t("i18n-next7.chromeExtension.reconnectExtension", {
                    defaultValue: "Reconnect extension"
                  })
                : extensionMismatch === "ahead"
                  ? t("screens4_6.settings.sidebar.items.browserExtension")
                  : t("i18n-next7.chromeExtension.updateExtension", {
                      defaultValue: "Update extension"
                    })}
            </EditorButton>
          }
          className="nt-web-prompt-extension-banner-f0ea7b-sx-1"
        >
          {extensionMismatch === "host_outdated"
            ? t("i18n-next7.chromeExtension.hostOutdated", {
                defaultValue:
                  "Browser bridge needs reconnect after NodeTool update"
              })
            : extensionMismatch === "ahead"
              ? extensionStatus?.connectedVersion &&
                extensionStatus?.bundledVersion
                ? t("i18n-next7.chromeExtension.aheadWithVersions", {
                    current: extensionStatus.connectedVersion,
                    latest: extensionStatus.bundledVersion,
                    defaultValue:
                      "Extension v{{current}} is newer than this NodeTool build (v{{latest}})"
                  })
                : t("i18n-next7.chromeExtension.aheadGeneric", {
                    defaultValue:
                      "Connected extension is newer than this NodeTool build"
                  })
              : extensionStatus?.connectedVersion &&
                  extensionStatus?.bundledVersion
                ? t("i18n-next7.chromeExtension.updateAvailableWithVersions", {
                    current: extensionStatus.connectedVersion,
                    latest: extensionStatus.bundledVersion,
                    defaultValue:
                      "Extension update available (v{{current}} → v{{latest}})"
                  })
                : extensionStatus?.bundledVersion
                  ? t("i18n-next7.chromeExtension.updateAvailableToVersion", {
                      latest: extensionStatus.bundledVersion,
                      defaultValue: "Extension update available (v{{latest}})"
                    })
                  : t("i18n-next7.chromeExtension.updateAvailable", {
                      defaultValue: "Extension update available"
                    })}
        </AlertBanner>
      )}
    </>
  );
};

export default memo(PromptExtensionBanner);
