/**
 * Settings → Workspace → Cloud account. Desktop only.
 *
 * One cloud sign-in serves this app, the node editor and the timeline on one
 * computer. Electron main runs the account helper and sends this section the
 * account state over `window.api.cloudAccount`. The state holds no token.
 * Renders nothing when that bridge is absent, as in the browser build.
 */

import React, { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CloudAccountState } from "../../window";
import ErrorBanner from "../support/ErrorBanner";
import CloudSignOutDialog from "./CloudSignOutDialog";
import { countCloudDrafts, type DraftCounts } from "../../lib/cloud/waitingDrafts";
import {
  AlertBanner,
  Caption,
  Card,
  EditorButton,
  FlexColumn,
  FlexRow,
  SPACING,
  Text
} from "../ui_primitives";
import "./CloudAccountSettings.css";

const CloudAccountSettings: React.FC = () => {
  const { t } = useTranslation();
  const accountApi =
    typeof window !== "undefined" ? window.api?.cloudAccount : undefined;

  const [account, setAccount] = useState<CloudAccountState | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The counts the sign-out dialog shows, or undefined while it is closed.
  const [signOutCounts, setSignOutCounts] = useState<DraftCounts | null | undefined>(undefined);

  useEffect(() => {
    if (!accountApi) {
      return undefined;
    }
    let active = true;
    const unsubscribe = accountApi.onChange((next) => {
      if (active) {
        setAccount(next);
      }
    });
    accountApi
      .state()
      .then((next) => {
        if (active) {
          setAccount(next);
        }
      })
      .catch((e: unknown) => {
        if (active) {
          setError(e instanceof Error ? e.message : String(e));
        }
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [accountApi]);

  const run = useCallback(async (action: () => Promise<void>) => {
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const handleSignIn = useCallback(() => {
    if (accountApi) {
      void run(accountApi.signIn);
    }
  }, [accountApi, run]);
  const handleCancel = useCallback(() => {
    if (accountApi) {
      void run(accountApi.cancelSignIn);
    }
  }, [accountApi, run]);
  const signOutNow = useCallback(() => {
    setSignOutCounts(undefined);
    if (accountApi) {
      void run(accountApi.signOut);
    }
  }, [accountApi, run]);
  const handleSignOut = useCallback(async () => {
    if (!account) {
      return;
    }
    const counts = await countCloudDrafts(account);
    if (counts && counts.waiting === 0 && counts.unsent === 0) {
      signOutNow();
      return;
    }
    // FR30: changes not sent yet, or no answer from the local server.
    setSignOutCounts(counts);
  }, [account, signOutNow]);
  const handleSignOutCancel = useCallback(() => setSignOutCounts(undefined), []);

  // A sign-out made in another app closes the dialog.
  useEffect(() => {
    if (account?.state !== "signedIn") {
      setSignOutCounts(undefined);
    }
  }, [account?.state]);

  if (!accountApi) {
    return null;
  }

  const status = (() => {
    if (!account) {
      return null;
    }
    if (account.state === "signedIn") {
      return t("cloudAccount.signedInAs", { name: account.displayName });
    }
    if (account.state === "signingIn") {
      return t("cloudAccount.signingIn");
    }
    return account.serverEndPending
      ? t("cloudAccount.serverEndPending")
      : t("cloudAccount.signedOut");
  })();

  const canUse = account !== null && account.available && account.cloudAvailable;

  return (
    <div className="settings-section">
      <Text component="h2" size="big" id="cloud-account" className="settings-heading">
        {t("cloudAccount.title")}
      </Text>
      <div className="settings-item">
        <FlexColumn gap={SPACING.xl}>
          <Text className="description">{t("cloudAccount.description")}</Text>

          {account && !account.available && (
            <AlertBanner severity="info">{t("cloudAccount.unavailable")}</AlertBanner>
          )}
          {account && account.available && !account.cloudAvailable && (
            <AlertBanner severity="info">
              {account.message || t("cloudAccount.cloudOff")}
            </AlertBanner>
          )}
          {account && account.available && !account.keychainAvailable && (
            <AlertBanner severity="warning">{t("cloudAccount.noKeychain")}</AlertBanner>
          )}

          {account && account.available && (
            <Card variant="outlined" padding="spacious" radius="lg">
              <FlexColumn gap={SPACING.lg}>
                <FlexRow align="center" justify="space-between" gap={SPACING.lg} wrap>
                  <FlexColumn gap={SPACING.xs} className="nt-web-cloud-account-settings-a01268-sx-1">
                    <Text>{status}</Text>
                    {account.serverOrigin && (
                      <Caption size="small" color="secondary">
                        {t("cloudAccount.server", { server: account.serverOrigin })}
                      </Caption>
                    )}
                    {account.cloudAvailable &&
                      account.state !== "signedIn" &&
                      account.message && (
                        <Caption size="small" color="secondary">
                          {account.message}
                        </Caption>
                      )}
                  </FlexColumn>

                  {canUse && (
                    <FlexRow gap={SPACING.md} align="center" className="nt-web-cloud-account-settings-a01268-sx-2">
                      {account.state === "signedOut" && (
                        <EditorButton
                          variant="contained"
                          size="small"
                          onClick={handleSignIn}
                          className="nt-web-cloud-account-settings-a01268-sx-3"
                        >
                          {t("cloudAccount.signIn")}
                        </EditorButton>
                      )}
                      {account.state === "signingIn" && (
                        <EditorButton
                          variant="outlined"
                          color="inherit"
                          size="small"
                          onClick={handleCancel}
                          className="nt-web-cloud-account-settings-a01268-sx-3"
                        >
                          {t("cloudAccount.cancel")}
                        </EditorButton>
                      )}
                      {account.state === "signedIn" && (
                        <EditorButton
                          variant="outlined"
                          color="inherit"
                          size="small"
                          onClick={() => void handleSignOut()}
                          className="nt-web-cloud-account-settings-a01268-sx-3"
                        >
                          {t("cloudAccount.signOut")}
                        </EditorButton>
                      )}
                    </FlexRow>
                  )}
                </FlexRow>

                {canUse && account.state === "signedIn" && (
                  <Caption size="small" color="secondary" className="nt-web-cloud-account-settings-a01268-sx-4">
                    {t("cloudAccount.signOutNote")}
                  </Caption>
                )}
              </FlexColumn>
            </Card>
          )}

        {account && signOutCounts !== undefined && (
          <CloudSignOutDialog
            account={account}
            counts={signOutCounts}
            onSignOut={signOutNow}
            onCancel={handleSignOutCancel}
          />
        )}

        {error && (
          <ErrorBanner
            report={{
              source: "operation-failure",
              summary: "Cloud account action failed",
              errorText: error
            }}
          >
            {error}
          </ErrorBanner>
        )}
        </FlexColumn>
      </div>
    </div>
  );
};

export default CloudAccountSettings;
