import { useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { trpc } from "../../lib/trpc";
import ErrorBanner from "../support/ErrorBanner";
import {
  Caption,
  Chip,
  CodeBlock,
  EditorButton,
  ExternalLink,
  FlexColumn,
  FlexRow,
  SPACING,
  Text
} from "../ui_primitives";
import "./DreaminaCard.css";

const DREAMINA_SETUP_KEY = ["dreamina", "setup"] as const;

function openAuthTab(title: string): Window | null {
  const popup = window.open("", "_blank", "width=640,height=760");
  if (!popup) return null;
  try {
    popup.opener = null;
    popup.document.title = title;
  } catch {
    // Popup can still be navigated even if document access is blocked.
  }
  return popup;
}

export default function DreaminaCard() {
  const theme = useTheme();
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const wasLoggedIn = useRef(false);
  const authEpochRef = useRef(0);

  const status = useQuery({
    queryKey: DREAMINA_SETUP_KEY,
    queryFn: () => trpc.dreamina.status.query(),
    staleTime: 10_000,
    retry: false,
    refetchInterval: (query) => {
      if (query.state.data?.installing) return 1000;
      if (query.state.data?.signingIn) return 2000;
      return false;
    }
  });

  const invalidateModels = useCallback(async (): Promise<void> => {
    await queryClient.invalidateQueries({
      predicate: (query) => {
        const head = query.queryKey[0];
        return (
          typeof head === "string" &&
          (head === "providers" ||
            head.endsWith("-models") ||
            head.endsWith("_models"))
        );
      }
    });
  }, [queryClient]);

  const refresh = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: DREAMINA_SETUP_KEY });
    await invalidateModels();
  };

  // Once device-code approval completes during polling, refresh model lists automatically.
  useEffect(() => {
    const loggedIn = status.data?.loggedIn === true;
    if (loggedIn && !wasLoggedIn.current) {
      void invalidateModels();
    }
    wasLoggedIn.current = loggedIn;
  }, [status.data?.loggedIn, invalidateModels]);

  const refreshAccount = useMutation({
    onMutate: () => {
      const epoch = authEpochRef.current;
      return { epoch };
    },
    mutationFn: () => trpc.dreamina.status.query({ refresh: true }),
    onSuccess: async (fresh, _variables, context) => {
      if (!context || authEpochRef.current !== context.epoch) {
        return;
      }
      queryClient.setQueryData(DREAMINA_SETUP_KEY, fresh);
      await invalidateModels();
    },
    retry: false
  });

  const beginAuthTransition = async (): Promise<void> => {
    authEpochRef.current += 1;
    refreshAccount.reset();
    await queryClient.cancelQueries({ queryKey: DREAMINA_SETUP_KEY });
  };

  const install = useMutation({
    mutationFn: () =>
      trpc.dreamina.install.mutate(undefined, {
        context: { skipBatch: true }
      }),
    onSuccess: () => refresh(),
    retry: false
  });

  const startLogin = useMutation({
    onMutate: () => beginAuthTransition(),
    mutationFn: async () => {
      const popup = openAuthTab("Dreamina");
      try {
        const result = await trpc.dreamina.startLogin.mutate(undefined, {
          context: { skipBatch: true }
        });
        if (result.status === "pending") {
          if (popup && !popup.closed) {
            popup.location.href = result.verificationUrl;
          }
        } else if (popup && !popup.closed) {
          popup.close();
        }
        return result;
      } catch (err) {
        if (popup && !popup.closed) {
          popup.close();
        }
        throw err;
      }
    },
    onSuccess: () => refresh(),
    retry: false
  });

  const cancelLogin = useMutation({
    onMutate: () => beginAuthTransition(),
    mutationFn: () =>
      trpc.dreamina.cancelLogin.mutate(undefined, {
        context: { skipBatch: true }
      }),
    onSuccess: () => refresh(),
    retry: false
  });

  const logout = useMutation({
    onMutate: () => beginAuthTransition(),
    mutationFn: () =>
      trpc.dreamina.logout.mutate(undefined, {
        context: { skipBatch: true }
      }),
    onSuccess: () => refresh(),
    retry: false
  });

  const data = status.data;
  const installing = install.isPending || data?.installing === true;
  const signingIn = startLogin.isPending || data?.signingIn === true;
  const installed = data?.installed === true;
  const loggedIn = data?.loggedIn === true;
  const pendingLogin = data?.pendingLogin ?? null;

  const errorMessage =
    install.error?.message ??
    startLogin.error?.message ??
    cancelLogin.error?.message ??
    logout.error?.message ??
    refreshAccount.error?.message ??
    data?.loginError ??
    status.error?.message ??
    null;

  const chipLabel = status.isLoading
    ? t("dreamina.checking")
    : !data || !data.available
      ? t("dreamina.statusUnavailable")
      : installing
        ? t("dreamina.installing")
        : loggedIn
          ? t("dreamina.connected")
          : signingIn
            ? t("dreamina.waitingForApproval")
            : installed
              ? t("dreamina.installed")
              : t("dreamina.notInstalled");

  const accountSummary = [
    data?.account?.displayName,
    data?.account?.availableCredits
      ? t("dreamina.balance", { amount: data.account.availableCredits })
      : null,
    data?.version ? `v${data.version}` : null
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <FlexColumn
      component="article"
      aria-label="Dreamina"
      gap={SPACING.lg}
      sx={{ borderBottom: `1px solid ${theme.vars.palette.divider}` }} className="nt-web-dreamina-card-6215bb-sx-1"
    >
      <FlexRow align="center" gap={SPACING.md}>
        <Text>Dreamina</Text>
        <Chip size="small" label={chipLabel} />
      </FlexRow>

      <Caption size="small" className="nt-web-dreamina-card-6215bb-sx-2">
        {t("dreamina.description")}
      </Caption>

      {errorMessage && (
        <ErrorBanner
          report={{
            source: "operation-failure",
            summary: t("dreamina.setupFailed"),
            errorText: errorMessage
          }}
          onRetry={() => {
            if (install.error) {
              install.mutate();
            } else if (startLogin.error) {
              startLogin.mutate();
            } else if (refreshAccount.error) {
              refreshAccount.mutate();
            } else if (data?.loginError) {
              startLogin.mutate();
            } else {
              void status.refetch();
            }
          }}
        >
          {errorMessage}
        </ErrorBanner>
      )}

      {data?.reason && <Caption>{data.reason}</Caption>}

      {!installed ? (
        <>
          <Caption>{t("dreamina.installDescription")}</Caption>
          <EditorButton
            variant="contained"
            size="small"
            disabled={!data?.canInstall || status.isLoading}
            loading={installing}
            onClick={() => install.mutate()}
            className="nt-web-dreamina-card-6215bb-sx-3"
          >
            {status.isLoading
              ? t("dreamina.checking")
              : installing
                ? t("dreamina.installing")
                : t("dreamina.install")}
          </EditorButton>
        </>
      ) : loggedIn ? (
        <>
          {accountSummary && <Caption>{accountSummary}</Caption>}
          <FlexRow align="center" gap={SPACING.md} wrap>
            <EditorButton
              variant="outlined"
              color="inherit"
              size="small"
              disabled={logout.isPending || refreshAccount.isPending}
              loading={status.isFetching || refreshAccount.isPending}
              onClick={() => refreshAccount.mutate()}
            >
              {t("dreamina.refresh")}
            </EditorButton>
            <EditorButton
              variant="outlined"
              color="inherit"
              size="small"
              loading={logout.isPending}
              onClick={() => logout.mutate()}
            >
              {t("dreamina.signOut")}
            </EditorButton>
          </FlexRow>
        </>
      ) : pendingLogin ? (
        <>
          <Text>{t("dreamina.approveInstructions")}</Text>
          <Caption>{t("dreamina.verificationCode")}</Caption>
          <CodeBlock language="text" copyable>
            {pendingLogin.userCode}
          </CodeBlock>
          <FlexRow align="center" gap={SPACING.md} wrap>
            <ExternalLink href={pendingLogin.verificationUrl} iconVariant="open">
              {t("dreamina.openSignIn")}
            </ExternalLink>
            <EditorButton
              variant="outlined"
              color="inherit"
              size="small"
              loading={cancelLogin.isPending}
              onClick={() => cancelLogin.mutate()}
            >
              {t("dreamina.cancel")}
            </EditorButton>
          </FlexRow>
        </>
      ) : (
        <>
          <Caption>{t("dreamina.signInDescription")}</Caption>
          <EditorButton
            variant="contained"
            size="small"
            disabled={status.isLoading}
            loading={signingIn}
            onClick={() => startLogin.mutate()}
            className="nt-web-dreamina-card-6215bb-sx-3"
          >
            {signingIn ? t("dreamina.startingSignIn") : t("dreamina.signIn")}
          </EditorButton>
        </>
      )}
    </FlexColumn>
  );
}
