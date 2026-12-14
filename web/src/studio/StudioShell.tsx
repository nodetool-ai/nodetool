/** @jsxImportSource @emotion/react */
/**
 * The Studio chrome: a thin 48px topbar over a full-height body.
 *
 * In main navigation mode (Make, Library, Account), it shows the NodeTool
 * brand, Make and Library navigation tabs, credit balance, active paid plan
 * badge, and account avatar. In focus editor mode (Storyboard, Script,
 * Timeline), it collapses to a back link to Make, the document title, a
 * surface badge, and page actions.
 */

import { useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import ArrowBackRoundedIcon from "@mui/icons-material/ArrowBackRounded";
import BoltRoundedIcon from "@mui/icons-material/BoltRounded";
import {
  BORDER_RADIUS,
  Box,
  Chip,
  EditorButton,
  FlexColumn,
  FlexRow,
  MOTION,
  SPACING,
  Text,
  Tooltip
} from "../components/ui_primitives";
import { useAuth } from "../stores/useAuth";
import { useGenerationActivityTracking } from "../hooks/useGenerationActivityTracking";
import { useStudioCredits } from "./useStudioCredits";
import { useStudioAssistantModel } from "./useStudioAssistantModel";
import { StudioProvider } from "./StudioContext";

const CreditsChip = () => {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { status, remaining, loading, unavailable } = useStudioCredits();
  const formattedRemaining = new Intl.NumberFormat(i18n.language).format(
    remaining
  );
  const title = unavailable
    ? t("screen_remaining.studio.creditLoadError")
    : status
      ? t("i18n-next99.studio.creditsTooltip", {
          plan: status.plan.name,
          spent: status.spentCredits,
          granted: status.grantedCredits
        })
      : t("screen_remaining.studio.accountTitle");
  const label = loading
    ? t("screen_remaining.studio.creditsLoading")
    : unavailable
      ? t("screen_remaining.studio.creditsUnavailable")
      : `${formattedRemaining} credits`;
  return (
    <Tooltip title={title}>
      <span>
        <Chip
          compact
          clickable
          onClick={() => navigate("/studio/account")}
          color={
            loading || unavailable
              ? "default"
              : remaining > 0
                ? "primary"
                : "error"
          }
          icon={<BoltRoundedIcon />}
          label={label}
        />
      </span>
    </Tooltip>
  );
};

interface StudioShellProps {
  /** Page title shown in focus-editor mode. */
  title?: string;
  /** Surface badge shown in focus-editor mode (e.g. "Storyboard", "Timeline"). */
  surfaceLabel?: string;
  /** Focus-editor header with a back link instead of top-level navigation. */
  showBack?: boolean;
  /** Destination for the focus-editor back button. Defaults to `/studio`. */
  backTo?: string;
  /** Label for the focus-editor back button. Defaults to "Back to Make". */
  backLabel?: string;
  /** Page-specific header actions (e.g. "Create video"). */
  actions?: React.ReactNode;
  children: React.ReactNode;
}

const StudioShell = ({
  title,
  surfaceLabel,
  showBack = true,
  backTo = "/studio",
  backLabel = "Back to Make",
  actions,
  children
}: StudioShellProps) => {
  const theme = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const { status } = useStudioCredits();
  const user = useAuth((state) => state.user);
  const userEmail =
    user && "email" in user && typeof user.email === "string" ? user.email : "";
  const avatarInitial = (userEmail.trim()[0] ?? "N").toUpperCase();
  const showPlanBadge = Boolean(status && status.plan.id !== "free");
  useStudioAssistantModel();
  useGenerationActivityTracking();

  const isMake = location.pathname === "/studio";
  const isLibrary = location.pathname === "/studio/library";
  const isAccount = location.pathname === "/studio/account";

  return (
    <StudioProvider>
      <FlexColumn
        fullHeight
        sx={{
          width: "100%",
          minHeight: 0,
          backgroundColor: theme.vars.palette.background.default
        }}
      >
        <FlexRow
          component="header"
          align="center"
          gap={SPACING.md}
          sx={{
            flexShrink: 0,
            minHeight: 48,
            px: { xs: SPACING.md, sm: SPACING.lg },
            py: SPACING.sm,
            backgroundColor: theme.vars.palette.background.paper,
            borderBottom: `1px solid ${theme.vars.palette.divider}`
          }}
        >
          {showBack ? (
            <>
              <EditorButton
                size="small"
                variant="text"
                startIcon={<ArrowBackRoundedIcon />}
                onClick={() => navigate(backTo)}
              >
                {backLabel}
              </EditorButton>
              {title && (
                <Text size="normal" weight={600} truncate sx={{ minWidth: 0 }}>
                  {title}
                </Text>
              )}
              <FlexRow sx={{ flex: 1 }} />
              {surfaceLabel && <Chip compact label={surfaceLabel} />}
              {actions}
              <CreditsChip />
            </>
          ) : (
            <>
              <Box
                component="button"
                type="button"
                onClick={() => navigate("/studio")}
                aria-label="NodeTool, go to Make"
                sx={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: SPACING.sm,
                  background: "none",
                  border: 0,
                  p: 0,
                  cursor: "pointer",
                  color: "inherit",
                  borderRadius: BORDER_RADIUS.sm,
                  "&:focus-visible": {
                    outline: `2px solid ${theme.vars.palette.primary.main}`,
                    outlineOffset: 2
                  }
                }}
              >
                <Box
                  component="img"
                  src="/nodetool_icon.png"
                  alt=""
                  sx={{ width: 20, height: 20, display: "block", flexShrink: 0 }}
                />
                <Text
                  size="small"
                  weight={600}
                  sx={{ display: { xs: "none", sm: "inline" } }}
                >
                  NodeTool
                </Text>
              </Box>

              <FlexRow
                component="nav"
                aria-label="Main"
                align="center"
                gap={SPACING.xs}
              >
                {(
                  [
                    { label: "Make", path: "/studio", active: isMake },
                    { label: "Library", path: "/studio/library", active: isLibrary }
                  ] as const
                ).map((item) => (
                  <Box
                    key={item.path}
                    component="button"
                    type="button"
                    aria-current={item.active ? "page" : undefined}
                    onClick={() => navigate(item.path)}
                    sx={{
                      background: item.active
                        ? theme.vars.palette.action.selected
                        : "none",
                      border: 0,
                      borderRadius: BORDER_RADIUS.md,
                      height: 32,
                      px: SPACING.md,
                      cursor: "pointer",
                      color: item.active
                        ? theme.vars.palette.text.primary
                        : theme.vars.palette.text.secondary,
                      fontWeight: 500,
                      fontSize: theme.typography.body2.fontSize,
                      transition: `background-color ${MOTION.fast}`,
                      "&:hover": {
                        backgroundColor: item.active
                          ? theme.vars.palette.action.selected
                          : theme.vars.palette.action.hover
                      },
                      "&:focus-visible": {
                        outline: `2px solid ${theme.vars.palette.primary.main}`,
                        outlineOffset: 2
                      }
                    }}
                  >
                    {item.label}
                  </Box>
                ))}
              </FlexRow>

              <FlexRow sx={{ flex: 1 }} />
              {actions}
              <CreditsChip />
              {showPlanBadge && status && (
                <Chip compact label={status.plan.name} />
              )}
              <Tooltip title="Account">
                <Box
                  component="button"
                  type="button"
                  aria-label="Account"
                  aria-current={isAccount ? "page" : undefined}
                  onClick={() => navigate("/studio/account")}
                  sx={{
                    width: 28,
                    height: 28,
                    borderRadius: BORDER_RADIUS.pill,
                    border: `1px solid ${
                      isAccount
                        ? theme.vars.palette.primary.main
                        : theme.vars.palette.divider
                    }`,
                    backgroundColor: isAccount
                      ? theme.vars.palette.action.selected
                      : theme.vars.palette.action.hover,
                    color: isAccount
                      ? theme.vars.palette.text.primary
                      : theme.vars.palette.text.secondary,
                    fontSize: theme.typography.caption.fontSize,
                    fontWeight: 600,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                    p: 0,
                    flexShrink: 0,
                    transition: `background-color ${MOTION.fast}, border-color ${MOTION.normal}`,
                    "&:hover": {
                      backgroundColor: theme.vars.palette.action.selected
                    },
                    "&:focus-visible": {
                      outline: `2px solid ${theme.vars.palette.primary.main}`,
                      outlineOffset: 2
                    }
                  }}
                >
                  {avatarInitial}
                </Box>
              </Tooltip>
            </>
          )}
        </FlexRow>
        <FlexColumn sx={{ flex: 1, minHeight: 0, width: "100%" }}>
          {children}
        </FlexColumn>
      </FlexColumn>
    </StudioProvider>
  );
};

export default StudioShell;
