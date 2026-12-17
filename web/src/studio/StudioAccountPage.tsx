/** @jsxImportSource @emotion/react */
/**
 * Studio Account (`/studio/account`): balance, plan selection, full workspace
 * switch, and desktop app download in a two-column card grid.
 */

import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import DownloadRoundedIcon from "@mui/icons-material/DownloadRounded";
import OpenInNewRoundedIcon from "@mui/icons-material/OpenInNewRounded";
import {
  AlertBanner,
  BORDER_RADIUS,
  Box,
  Card,
  EditorButton,
  FlexColumn,
  FlexRow,
  LoadingSpinner,
  SPACING,
  Text
} from "../components/ui_primitives";
import { trpc } from "../trpc/client";
import { useStudioCredits } from "./useStudioCredits";
import StudioShell from "./StudioShell";

const TOPUP_CREDITS = 1_000;

const Eyebrow = ({ children }: { children: React.ReactNode }) => (
  <Text
    size="smaller"
    color="secondary"
    sx={{
      fontFamily: "var(--font-mono)",
      letterSpacing: "0.08em",
      textTransform: "uppercase"
    }}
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
      sx={{
        pt: SPACING.sm,
        borderTop: `1px solid ${theme.vars.palette.divider}`,
        minHeight: 40
      }}
    >
      <Box sx={{ minWidth: 0, flex: 1 }}>{left}</Box>
      <Box sx={{ flexShrink: 0 }}>{right}</Box>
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
        sx={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          px: SPACING.lg,
          py: SPACING.xl
        }}
      >
        <FlexColumn
          gap={SPACING.lg}
          sx={{ width: "100%", maxWidth: 960, mx: "auto" }}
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
            sx={{
              display: "grid",
              gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" },
              gap: SPACING.md
            }}
          >
            {/* Balance card */}
            {status && (
              <Card
                variant="outlined"
                padding="comfortable"
                sx={{
                  borderRadius: BORDER_RADIUS.lg,
                  display: "flex",
                  flexDirection: "column",
                  gap: SPACING.md
                }}
              >
                <Eyebrow>Balance</Eyebrow>
                <Text
                  size="big"
                  weight={600}
                  sx={{ fontVariantNumeric: "tabular-nums" }}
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
                      sx={{ fontVariantNumeric: "tabular-nums" }}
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
                      sx={{ fontVariantNumeric: "tabular-nums" }}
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
                sx={{
                  borderRadius: BORDER_RADIUS.lg,
                  display: "flex",
                  flexDirection: "column",
                  gap: SPACING.md
                }}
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
              sx={{
                borderRadius: BORDER_RADIUS.lg,
                display: "flex",
                flexDirection: "column",
                gap: SPACING.md,
                gridColumn: "1 / -1"
              }}
            >
              <Eyebrow>Full workspace</Eyebrow>
              <FlexRow align="center" gap={SPACING.md} wrap>
                <Text size="small" sx={{ flex: "1 1 240px" }}>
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
              sx={{
                borderRadius: BORDER_RADIUS.lg,
                display: "flex",
                flexDirection: "column",
                gap: SPACING.md,
                gridColumn: "1 / -1"
              }}
            >
              <Eyebrow>Desktop app</Eyebrow>
              <FlexRow align="center" gap={SPACING.md} wrap>
                <Text size="small" sx={{ flex: "1 1 240px" }}>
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
