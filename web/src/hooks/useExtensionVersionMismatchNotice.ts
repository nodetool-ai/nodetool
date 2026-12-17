import { useEffect } from "react";
import { useTranslation } from "react-i18next";

import {
  resolveExtensionVersionMismatch,
  useExtensionStatus,
  type ExtensionVersionMismatch
} from "../serverState/useExtensionStatus";
import { useNotificationStore } from "../stores/NotificationStore";
import { openBrowserExtensionSettings } from "../lib/chromeExtensionProvider";
import { isCloudProfile } from "../lib/runtimeConfig";

const EXTENSION_MISMATCH_DEDUPE_KEY = "chrome-extension-version-mismatch";

/** Session-scoped set of mismatch keys already surfaced to the user. */
const announcedMismatches = new Set<string>();

/** Reset session-scoped mismatch deduplication in tests. */
export const resetExtensionMismatchNoticeForTests = (): void => {
  announcedMismatches.clear();
};

const formatMismatchNotice = (
  t: ReturnType<typeof useTranslation>["t"],
  mismatch: ExtensionVersionMismatch,
  connectedVersion: string | null,
  bundledVersion: string | null
): { content: string; actionLabel: string } => {
  if (mismatch === "outdated") {
    return {
      content:
        connectedVersion && bundledVersion
          ? t("i18n-next7.chromeExtension.notice.outdatedWithVersions", {
              current: connectedVersion,
              latest: bundledVersion,
              defaultValue:
                "Chrome extension update available (v{{current}} → v{{latest}}). Reload the extension in Chrome so browser providers stay in sync."
            })
          : t("i18n-next7.chromeExtension.notice.outdatedGeneric", {
              defaultValue:
                "A newer version of the NodeTool Chrome extension is available."
            }),
      actionLabel: t("i18n-next7.chromeExtension.updateExtension", {
        defaultValue: "Update extension"
      })
    };
  }

  if (mismatch === "legacy") {
    return {
      content: bundledVersion
        ? t("i18n-next7.chromeExtension.notice.legacyWithVersion", {
            latest: bundledVersion,
            defaultValue:
              "Your connected Chrome extension is an older build (v{{latest}} is available). Update it in Settings → Browser extension."
          })
        : t("i18n-next7.chromeExtension.notice.legacyGeneric", {
            defaultValue:
              "Your connected Chrome extension is an older build. Update it in Settings → Browser extension."
          }),
      actionLabel: t("i18n-next7.chromeExtension.updateExtension", {
        defaultValue: "Update extension"
      })
    };
  }

  if (mismatch === "ahead") {
    return {
      content:
        connectedVersion && bundledVersion
          ? t("i18n-next7.chromeExtension.notice.aheadWithVersions", {
              current: connectedVersion,
              latest: bundledVersion,
              defaultValue:
                "Chrome extension v{{current}} is newer than this NodeTool build (v{{latest}}). Update NodeTool or load the matching bundled extension."
            })
          : t("i18n-next7.chromeExtension.notice.aheadGeneric", {
              defaultValue:
                "Your connected Chrome extension is newer than this NodeTool build."
            }),
      actionLabel: t("screens4_6.settings.sidebar.items.browserExtension")
    };
  }

  return {
    content: t("i18n-next7.chromeExtension.notice.hostOutdated", {
      defaultValue:
        "NodeTool’s browser bridge is running an older host process. Click Connect to Chrome in Browser extension settings and reload the extension."
    }),
    actionLabel: t("i18n-next7.chromeExtension.reconnectExtension", {
      defaultValue: "Reconnect extension"
    })
  };
};

/**
 * Checks Chrome extension version status once per local workspace session
 * (without aggressive polling) and raises a single deduplicated warning toast
 * with a 1-click link to Settings -> Browser extension when mismatched.
 */
export function useExtensionVersionMismatchNotice(): void {
  const { t } = useTranslation();
  const enabled = !isCloudProfile();
  const { status } = useExtensionStatus({ enabled, poll: false });

  useEffect(() => {
    if (!enabled || !status) {
      return;
    }
    const mismatch = resolveExtensionVersionMismatch(status);
    if (!status.connected || mismatch === null) {
      if (status.connected) {
        useNotificationStore
          .getState()
          .removeNotificationsByKey(EXTENSION_MISMATCH_DEDUPE_KEY);
      }
      return;
    }

    const connectedVersion = status.connectedVersion ?? null;
    const bundledVersion = status.bundledVersion ?? null;
    const sessionKey = `${mismatch}:${connectedVersion ?? ""}:${bundledVersion ?? ""}`;
    if (announcedMismatches.has(sessionKey)) {
      return;
    }
    announcedMismatches.add(sessionKey);

    const { content, actionLabel } = formatMismatchNotice(
      t,
      mismatch,
      connectedVersion,
      bundledVersion
    );
    useNotificationStore.getState().addNotification({
      type: "warning",
      alert: true,
      content,
      dedupeKey: EXTENSION_MISMATCH_DEDUPE_KEY,
      replaceExisting: true,
      action: {
        label: actionLabel,
        onClick: openBrowserExtensionSettings
      }
    });
  }, [enabled, status, t]);
}

export default useExtensionVersionMismatchNotice;
