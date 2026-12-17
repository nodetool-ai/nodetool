/**
 * Compact setup menu at the top of Home (`NewProjectSurface`).
 *
 * Keeps remaining setup actions one click away without adding inline banners
 * above the media grid:
 * - Providers & local models: shown only while zero providers are connected;
 *   opens the unfiltered `ProviderOnboardingDialog`.
 * - Coding agents: shown only on a local install when at least one local
 *   coding agent (Claude Code, Codex, Antigravity) is detected; opens
 *   `LocalAgentsDialog`.
 *
 * Returns `null` once nothing remains to set up so `Set up ▾` disappears
 * automatically.
 */

import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { useTranslation } from "react-i18next";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import KeyOutlinedIcon from "@mui/icons-material/KeyOutlined";
import TerminalOutlinedIcon from "@mui/icons-material/TerminalOutlined";
import TuneOutlinedIcon from "@mui/icons-material/TuneOutlined";

import { useProviders } from "../../hooks/useProviders";
import { openProviderOnboarding } from "../../stores/ProviderOnboardingStore";
import {
  ContextMenu,
  EditorButton,
  MenuItemPrimitive
} from "../ui_primitives";
import { joinLabels } from "./LocalAgentsCard";
import LocalAgentsDialog from "./LocalAgentsDialog";
import { useLocalAgents } from "./useLocalAgents";
import { isElectron, isLocalhost } from "../../lib/env";
import { isCloudProfile } from "../../lib/runtimeConfig";

const MENU_WIDTH = 320;
const MENU_MAX_WIDTH = 340;
const PHONE_WIDTH = "calc(100vw - 32px)";
const MENU_PAPER_SX = {
  width: { xs: PHONE_WIDTH, sm: MENU_WIDTH },
  maxWidth: { xs: PHONE_WIDTH, sm: MENU_MAX_WIDTH }
} as const;

const SETUP_BUTTON_SX = {
  bgcolor: "background.paper",
  borderColor: "divider",
  color: "text.primary",
  "&:hover": {
    bgcolor: "action.hover",
    borderColor: "text.disabled"
  }
} as const;

/** In-process / empty stubs present even on a brand-new install with no keys. */
const BUILTIN_STUB_PROVIDERS: ReadonlySet<string> = new Set([
  "transformers_js",
  "empty"
]);

const HomeSetupMenu: React.FC = () => {
  const { t, i18n } = useTranslation();
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const [agentsDialogOpen, setAgentsDialogOpen] = useState(false);
  const listRef = useRef<HTMLUListElement | null>(null);

  const local = (isElectron || isLocalhost) && !isCloudProfile();
  const { providers } = useProviders();
  const { agents } = useLocalAgents();

  const hasConnectedProvider = useMemo(
    () =>
      providers.some(
        (p) =>
          !BUILTIN_STUB_PROVIDERS.has(p.provider) &&
          (p.capabilities?.length ?? 0) > 0
      ),
    [providers]
  );

  const showProvidersItem = !hasConnectedProvider;
  const showAgentsItem = local && agents.length > 0;
  const menuOpen = anchorEl !== null;

  const closeMenu = useCallback(() => {
    setAnchorEl(null);
  }, []);

  const handleOpenMenu = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      setAnchorEl(event.currentTarget);
    },
    []
  );

  useEffect(() => {
    if (!menuOpen) {
      return;
    }
    const first = listRef.current?.querySelector<HTMLElement>(
      '[role="menuitem"]:not(.Mui-disabled)'
    );
    first?.focus();
  }, [menuOpen]);

  const handleOpenProviders = useCallback(() => {
    closeMenu();
    openProviderOnboarding();
  }, [closeMenu]);

  const handleOpenAgents = useCallback(() => {
    closeMenu();
    setAgentsDialogOpen(true);
  }, [closeMenu]);

  const handleCloseAgents = useCallback(() => {
    setAgentsDialogOpen(false);
  }, []);

  if (!showProvidersItem && !showAgentsItem && !agentsDialogOpen) {
    return null;
  }

  const providersSecondary = local
    ? `${t("screens4_6.settings.tabs.providers")} · ${t("i18n-cont-settings-01.apiKeys.localModels.title")}`
    : t("batch2_7.providerOnboarding.chooseProvider", {
        defaultValue:
          "Choose an account or API key to generate images, video, audio, or chat."
      });
  const agentsLabel = t("localAgents.menuLabel", {
    defaultValue: "Use NodeTool from Claude Code or Codex"
  });
  const agentsSecondary =
    agents.length > 0
      ? t("localAgents.heading", {
          agents: joinLabels(agents, i18n.language)
        })
      : undefined;

  return (
    <>
      {(showProvidersItem || showAgentsItem) && (
        <>
          <EditorButton
            variant="outlined"
            color="inherit"
            size="small"
            density="compact"
            startIcon={<TuneOutlinedIcon />}
            endIcon={<ExpandMoreIcon />}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={handleOpenMenu}
            sx={SETUP_BUTTON_SX}
          >
            {t("i18n-next115.providerOnboarding.setUp")}
          </EditorButton>

          <ContextMenu
            open={menuOpen}
            anchorEl={anchorEl}
            onClose={closeMenu}
            anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
            transformOrigin={{ vertical: "top", horizontal: "right" }}
            maxHeight="70vh"
            paperSx={MENU_PAPER_SX}
            slotProps={{
              list: {
                ref: listRef
              }
            }}
          >
            {showProvidersItem && (
              <MenuItemPrimitive
                key="providers"
                label={t("batch2_7.providerOnboarding.title")}
                secondary={providersSecondary}
                icon={<KeyOutlinedIcon fontSize="small" />}
                onClick={handleOpenProviders}
              />
            )}
            {showAgentsItem && (
              <MenuItemPrimitive
                key="agents"
                label={agentsLabel}
                secondary={agentsSecondary}
                icon={<TerminalOutlinedIcon fontSize="small" />}
                onClick={handleOpenAgents}
              />
            )}
          </ContextMenu>
        </>
      )}

      <LocalAgentsDialog open={agentsDialogOpen} onClose={handleCloseAgents} />
    </>
  );
};

export default memo(HomeSetupMenu);
