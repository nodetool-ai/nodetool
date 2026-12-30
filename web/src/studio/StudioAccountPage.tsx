/** @jsxImportSource @emotion/react */
/**
 * Studio Account (`/studio/account`): balance, plan selection, full workspace
 * switch, and desktop app download in a two-column card grid.
 */

import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import { DownloadRoundedIcon, OpenInNewRoundedIcon } from "@nodetool-ai/ui/icons";
import { AlertBanner, Box, Card, EditorButton, FlexColumn, FlexRow, LoadingSpinner, SPACING, Text } from "../components/ui_primitives";
import { trpc } from "../trpc/client";
import { useStudioCredits } from "./useStudioCredits";
import StudioShell from "./StudioShell";
import "./StudioAccountPage.css";

const TOPUP_CREDITS = 1_000;

const Eyebrow = ({ children }: { children: React.ReactNode }) => (
  <Text
    size="smaller"
    color="secondary"
    sx={{ fontFamily: "var(--font-mono)" }} className="nt-web-studio-account-page-3294b1-sx-1"
  >
    {children}
  </Text>
);

const KvRow = ({
  left,
  right
}: {
  left: React.ReactNode;
  right: React.ReactNode;
}) => {
  const theme = useTheme();
  return (
    <FlexRow
      align="center"
      justify="space-between"
      gap={SPACING.md}
      sx={{ borderTop: `1px solid ${theme.vars.palette.divider}` }} className="nt-web-studio-account-page-3294b1-sx-2"
    >
      <Box className="nt-web-studio-account-page-3294b1-sx-3">{left}</Box>
      <Box className="nt-web-studio-account-page-3294b1-sx-4">{right}</Box>
    </FlexRow>
  );
};

const StudioAccountPage = () => {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const navigate = useNavigate();
  const { status, loading, unavailable, refetch } = useStudioCredits();
  const utils = trpc.useUtils();
  const [error, setError] = useState<string | null>(null);

  const onSettled = {
    onSuccess: () => {
      setError(null);
      void utils.credits.status.invalidate();
    },
    onError: (e: { message: string }) => setError(e.message)
  };
  const setPlan = trpc.credits.setPlan.useMutation(onSettled);
  const topup = trpc.credits.topup.useMutation(onSettled);

  const numberFormatter = new Intl.NumberFormat(i18n.language);

  return (
    <StudioShell showBack={false}>
      <FlexColumn
        className="nt-web-studio-account-page-3294b1-sx-5"
      >
        <FlexColumn
          gap={SPACING.lg}
          className="nt-web-studio-account-page-3294b1-sx-6"
        >
          <Text size="big" weight={600}>
            Account
          </Text>

          {loading && <LoadingSpinner />}
          {unavailable && (
            <AlertBanner severity="warning">
              {t("screen_remaining.studio.balanceUnknown")}{" "}
              <EditorButton size="small" onClick={refetch}>
                {t("screen_remaining.studio.retry")}
              </EditorButton>
            </AlertBanner>
          )}
          {error && (
            <AlertBanner severity="error" onClose={() => setError(null)}>
              {error}
            </AlertBanner>
          )}

          <Box
            sx={{ gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" } }} className="nt-web-studio-account-page-3294b1-sx-7"
          >
            {/* Balance card */}
            {status && (
              <Card
                variant="outlined"
                padding="comfortable"
                className="nt-web-studio-account-page-3294b1-sx-8"
              >
                <Eyebrow>Balance</Eyebrow>
                <Text
                  size="big"
                  weight={600}
                  className="nt-web-studio-account-page-3294b1-sx-9"
                >
                  {`${numberFormatter.format(status.balanceCredits)} credits`}
                </Text>

                <KvRow
                  left={
                    <Text size="small">
                      Included this period ({status.periodKey})
                    </Text>
                  }
                  right={
                    <Text
                      size="small"
                      className="nt-web-studio-account-page-3294b1-sx-9"
                    >
                      {numberFormatter.format(status.grantedCredits)}
                    </Text>
                  }
                />

                <KvRow
                  left={<Text size="small">Used this period</Text>}
                  right={
                    <Text
                      size="small"
                      className="nt-web-studio-account-page-3294b1-sx-9"
                    >
                      {numberFormatter.format(status.spentCredits)}
                    </Text>
                  }
                />

                {status.testTopupEnabled && (
                  <FlexRow align="center" gap={SPACING.sm} wrap>
                    <Text size="small" weight={500}>
                      Add credit
                    </Text>
                    <EditorButton
                      size="small"
                      variant="contained"
                      loading={topup.isPending}
                      onClick={() => topup.mutate({ credits: TOPUP_CREDITS })}
                    >
                      {topup.isPending
                        ? t("screen_remaining.studio.adding")
                        : t("screen_remaining.studio.addCredits", {
                            count: TOPUP_CREDITS
                          })}
                    </EditorButton>
                  </FlexRow>
                )}

                <Text size="smaller" color="secondary">
                  Credits cover all Studio text, image, video, and voice
                  generations at published model rates.
                </Text>
              </Card>
            )}

            {/* Plan card */}
            {status && (
              <Card
                variant="outlined"
                padding="comfortable"
                className="nt-web-studio-account-page-3294b1-sx-8"
              >
                <Eyebrow>Plan</Eyebrow>
                <Text size="big" weight={600}>
                  {status.plan.name}
                </Text>

                {status.plans.map((plan) => {
                  const current = plan.id === status.plan.id;
                  const priceLabel =
                    plan.priceUsdPerMonth === 0
                      ? null
                      : t("i18n-next99.studio.account.pricePerMonth", {
                          price: plan.priceUsdPerMonth
                        });
                  return (
                    <KvRow
                      key={plan.id}
                      left={
                        <FlexColumn gap={0.25}>
                          <Text size="small" weight={500}>
                            {plan.name}
                            {priceLabel ? ` · ${priceLabel}` : ""}
                          </Text>
                          <Text size="smaller" color="secondary">
                            {plan.blurb}
                          </Text>
                        </FlexColumn>
                      }
                      right={
                        current ? (
                          <Text
                            size="small"
                            sx={{ color: theme.vars.palette.success.main }}
                          >
                            {t("screen_remaining.studio.current")}
                          </Text>
                        ) : (
                          <EditorButton
                            size="small"
                            variant={
                              plan.priceUsdPerMonth === 0 ? "text" : "outlined"
                            }
                            color="inherit"
                            disabled={setPlan.isPending}
                            loading={
                              setPlan.isPending &&
                              setPlan.variables?.planId === plan.id
                            }
                            onClick={() => setPlan.mutate({ planId: plan.id })}
                            sx={
                              plan.priceUsdPerMonth === 0
                                ? undefined
                                : {
                                    borderColor: theme.vars.palette.divider,
                                    color: theme.vars.palette.text.primary
                                  }
                            }
                          >
                            {plan.priceUsdPerMonth === 0 ? "Switch" : "Choose"}
                          </EditorButton>
                        )
                      }
                    />
                  );
                })}
              </Card>
            )}

            {/* Full workspace */}
            <Card
              variant="outlined"
              padding="comfortable"
              className="nt-web-studio-account-page-3294b1-sx-10"
            >
              <Eyebrow>Full workspace</Eyebrow>
              <FlexRow align="center" gap={SPACING.md} wrap>
                <Text size="small" className="nt-web-studio-account-page-3294b1-sx-11">
                  Workflows, apps, games, model choice, logs and every editor in
                  tabs.
                </Text>
                <EditorButton
                  size="small"
                  variant="outlined"
                  color="inherit"
                  startIcon={<OpenInNewRoundedIcon />}
                  onClick={() => navigate("/workspace")}
                  sx={{
                    borderColor: theme.vars.palette.divider,
                    color: theme.vars.palette.text.primary
                  }}
                >
                  Open the full workspace
                </EditorButton>
              </FlexRow>
            </Card>

            {/* Desktop app */}
            <Card
              variant="outlined"
              padding="comfortable"
              className="nt-web-studio-account-page-3294b1-sx-10"
            >
              <Eyebrow>Desktop app</Eyebrow>
              <FlexRow align="center" gap={SPACING.md} wrap>
                <Text size="small" className="nt-web-studio-account-page-3294b1-sx-11">
                  NodeTool for desktop is free and open source. Run local models
                  with your files on your machine.
                </Text>
                <EditorButton
                  size="small"
                  variant="outlined"
                  color="inherit"
                  startIcon={<DownloadRoundedIcon />}
                  onClick={() =>
                    window.open(
                      "https://nodetool.ai",
                      "_blank",
                      "noopener,noreferrer"
                    )
                  }
                  sx={{
                    borderColor: theme.vars.palette.divider,
                    color: theme.vars.palette.text.primary
                  }}
                >
                  Get NodeTool for desktop
                </EditorButton>
              </FlexRow>
            </Card>
          </Box>
        </FlexColumn>
      </FlexColumn>
    </StudioShell>
  );
};

export default StudioAccountPage;
