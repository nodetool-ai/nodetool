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
import { ArrowBackRoundedIcon, BoltRoundedIcon } from "@nodetool-ai/ui/icons";
import { Box, Chip, EditorButton, FlexColumn, FlexRow, SPACING, Text, Tooltip } from "../components/ui_primitives";
import { useAuth } from "../stores/useAuth";
import { useGenerationActivityTracking } from "../hooks/useGenerationActivityTracking";
import { useStudioCredits } from "./useStudioCredits";
import { useStudioAssistantModel } from "./useStudioAssistantModel";
import { StudioProvider } from "./StudioContext";
import "./StudioShell.css";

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
        sx={{ backgroundColor: theme.vars.palette.background.default }} className="nt-web-studio-shell-fd1327-sx-1"
      >
        <FlexRow
          component="header"
          align="center"
          gap={SPACING.md}
          sx={{ px: { xs: SPACING.md, sm: SPACING.lg }, py: SPACING.sm, backgroundColor: theme.vars.palette.background.paper, borderBottom: `1px solid ${theme.vars.palette.divider}` }} className="nt-web-studio-shell-fd1327-sx-2"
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
                <Text size="normal" weight={600} truncate className="nt-web-studio-shell-fd1327-sx-3">
                  {title}
                </Text>
              )}
              <FlexRow className="nt-web-studio-shell-fd1327-sx-4" />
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
                sx={{ "&:focus-visible": {
                    outline: `2px solid ${theme.vars.palette.primary.main}`,
                    outlineOffset: 2
                  } }} className="nt-web-studio-shell-fd1327-sx-5"
              >
                <Box
                  component="img"
                  src="/nodetool_icon.png"
                  alt=""
                  className="nt-web-studio-shell-fd1327-sx-6"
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
                    sx={{ background: item.active
                        ? theme.vars.palette.action.selected
                        : "none", color: item.active
                        ? theme.vars.palette.text.primary
                        : theme.vars.palette.text.secondary, fontSize: theme.typography.body2.fontSize, "&:hover": {
                        backgroundColor: item.active
                          ? theme.vars.palette.action.selected
                          : theme.vars.palette.action.hover
                      }, "&:focus-visible": {
                        outline: `2px solid ${theme.vars.palette.primary.main}`,
                        outlineOffset: 2
                      } }} className="nt-web-studio-shell-fd1327-sx-7"
                  >
                    {item.label}
                  </Box>
                ))}
              </FlexRow>

              <FlexRow className="nt-web-studio-shell-fd1327-sx-4" />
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
                  sx={{ border: `1px solid ${
                      isAccount
                        ? theme.vars.palette.primary.main
                        : theme.vars.palette.divider
                    }`, backgroundColor: isAccount
                      ? theme.vars.palette.action.selected
                      : theme.vars.palette.action.hover, color: isAccount
                      ? theme.vars.palette.text.primary
                      : theme.vars.palette.text.secondary, fontSize: theme.typography.caption.fontSize, fontWeight: 600, "&:hover": {
                      backgroundColor: theme.vars.palette.action.selected
                    }, "&:focus-visible": {
                      outline: `2px solid ${theme.vars.palette.primary.main}`,
                      outlineOffset: 2
                    } }} className="nt-web-studio-shell-fd1327-sx-8"
                >
                  {avatarInitial}
                </Box>
              </Tooltip>
            </>
          )}
        </FlexRow>
        <FlexColumn className="nt-web-studio-shell-fd1327-sx-9">
          {children}
        </FlexColumn>
      </FlexColumn>
    </StudioProvider>
  );
};

export default StudioShell;
