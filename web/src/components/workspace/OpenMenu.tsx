import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import AccountTreeOutlinedIcon from "@mui/icons-material/AccountTreeOutlined";
import ArrowBackRoundedIcon from "@mui/icons-material/ArrowBackRounded";
import DescriptionOutlinedIcon from "@mui/icons-material/DescriptionOutlined";
import ExpandLessOutlinedIcon from "@mui/icons-material/ExpandLessOutlined";
import ExpandMoreOutlinedIcon from "@mui/icons-material/ExpandMoreOutlined";
import ExploreOutlinedIcon from "@mui/icons-material/ExploreOutlined";

import {
  BORDER_RADIUS,
  CONTROL,
  ContextMenu,
  MenuItemPrimitive,
  Divider,
  LoadingSpinner,
  SPACING
} from "../ui_primitives";
import {
  TEXT_FILE_TEMPLATES,
  useNewDocumentCatalog
} from "./newDocumentCatalog";
import { openPageTab } from "./openPageTab";
import { useGuidedFlowStarters } from "./useGuidedFlowStarters";
import useOnboardingStore from "../../stores/OnboardingStore";
import { useSettingsStore } from "../../stores/SettingsStore";

interface RootStarterCopy {
  labelKey: string;
  labelDefault: string;
  secondaryKey: string;
  secondaryDefault: string;
}

/** Root starter labels and descriptions, unified with Documents filter nouns. */
const ROOT_STARTER_COPY: Record<string, RootStarterCopy> = {
  image: {
    labelKey: "simple_entry.newMenu.mediaLabel",
    labelDefault: "Image, video or audio",
    secondaryKey: "simple_entry.newMenu.mediaSecondary",
    secondaryDefault: "Generate or transform media directly"
  },
  entity: {
    labelKey: "simple_entry.newMenu.referenceLabel",
    labelDefault: "Reference",
    secondaryKey: "simple_entry.newMenu.referenceSecondary",
    secondaryDefault: "A character, place, style or prop to reuse."
  },
  timeline: {
    labelKey: "simple_entry.newMenu.timelineTitle",
    labelDefault: "Timeline",
    secondaryKey: "simple_entry.newMenu.timelineSecondary",
    secondaryDefault: "Arrange and cut clips and audio in sequence."
  },
  storyboard: {
    labelKey: "simple_entry.newMenu.storyboardTitle",
    labelDefault: "Storyboard",
    secondaryKey: "simple_entry.newMenu.storyboardSecondary",
    secondaryDefault: "Plan shots on a board before cutting."
  },
  workflow: {
    labelKey: "simple_entry.newMenu.workflowLabel",
    labelDefault: "Workflow",
    secondaryKey: "simple_entry.newMenu.workflowSecondary",
    secondaryDefault: "Connect AI and media nodes on a canvas."
  },
  app: {
    labelKey: "simple_entry.newMenu.appLabel",
    labelDefault: "App",
    secondaryKey: "simple_entry.newMenu.appSecondary",
    secondaryDefault: "A simple screen anyone can run."
  },
  game: {
    labelKey: "simple_entry.newMenu.gameLabel",
    labelDefault: "Game",
    secondaryKey: "simple_entry.newMenu.gameSecondary",
    secondaryDefault: "Build and playtest a 2D or 3D game."
  },
  chat: {
    labelKey: "simple_entry.newMenu.chatLabel",
    labelDefault: "Chat",
    secondaryKey: "simple_entry.newMenu.chatSecondary",
    secondaryDefault: "Ask questions or build with an assistant."
  },
  sketch: {
    labelKey: "simple_entry.newMenu.sketchLabel",
    labelDefault: "Sketch",
    secondaryKey: "simple_entry.newMenu.sketchSecondary",
    secondaryDefault: "Draw or edit an image on a canvas."
  }
};

/** Catalog entries promoted to the root menu, omitted from Blank document. */
const PROMOTED_BLANK_KEYS: ReadonlySet<string> = new Set([
  "video",
  "storyboard",
  "workflow",
  "app",
  "chat"
]);

interface OpenMenuProps {
  anchorEl: HTMLElement | null;
  open: boolean;
  onClose: () => void;
}

type MenuView = "root" | "blank" | "texts";

/** The menu's width, and its room at most, in px. */
const MENU_WIDTH = 312;
const MENU_MAX_WIDTH = 340;
/**
 * A phone gets the full screen width less the popover's 16px edge margin
 * (MUI's `marginThreshold`). At 320px the menu hung off the + New button and
 * left a strip of page showing on the left.
 */
const PHONE_WIDTH = "calc(100vw - 32px)";
const SUBMENU_WIDTH = { xs: PHONE_WIDTH, sm: MENU_WIDTH };
const SUBMENU_MAX_WIDTH = { xs: PHONE_WIDTH, sm: MENU_MAX_WIDTH };
// Space kept between the menu and the bottom of the window.
const MENU_VIEWPORT_GAP = 16;
// The bottom status bar (PanelBottom's tab strip).
const STATUS_BAR_SELECTOR = ".panel-tabbar";

/**
 * The menu may grow down to the bottom of the window, but no further than the
 * top of the status bar, which is fixed over the window's bottom edge and hid
 * the last rows ("New skill", "New 3D model") at 1280×720. A fixed share of the
 * viewport hid most blank documents on short windows with no cue to scroll.
 */
export const menuMaxHeight = (anchorEl: HTMLElement | null): string => {
  if (!anchorEl) {
    return "70vh";
  }
  const top = Math.ceil(anchorEl.getBoundingClientRect().bottom);
  const statusBar = document.querySelector(STATUS_BAR_SELECTOR)
    ?.getBoundingClientRect();
  // Phones hide the status bar, which then measures 0×0 at the top of the
  // window and capped the menu at 0px.
  if (statusBar && statusBar.height > 0 && statusBar.top > top) {
    const room = Math.floor(statusBar.top) - top;
    return `${Math.max(room - MENU_VIEWPORT_GAP, 0)}px`;
  }
  // innerHeight, not 100vh: phone browsers size 100vh as if their toolbars
  // were hidden, which put the menu's last rows behind them.
  return `${Math.max(window.innerHeight - top - MENU_VIEWPORT_GAP, 0)}px`;
};

/**
 * The `[+]` menu for the workspace tab bar. Root starters cover media,
 * references, timelines, storyboards, workflows, apps and chats, followed by
 * the blank document submenu and examples shortcut. Starting a project lives
 * on the project selector to the left of New.
 */
const OpenMenu = ({ anchorEl, open, onClose }: OpenMenuProps) => {
  const { t } = useTranslation();
  const workbenchLayout = useSettingsStore(
    (state) => state.settings.workbenchLayout
  );
  const [view, setView] = useState<MenuView>("root");
  const [showMoreFormats, setShowMoreFormats] = useState(false);

  const close = useCallback(() => {
    setView("root");
    setShowMoreFormats(false);
    onClose();
  }, [onClose]);

  // A blank document made here finishes the getting-started step whose pill
  // opens this menu.
  const closeAfterCreate = useCallback(() => {
    useOnboardingStore.getState().markStep("keep-creating");
    close();
  }, [close]);

  const {
    entries,
    createTextFile,
    creating
  } = useNewDocumentCatalog({}, closeAfterCreate);
  const { starters, starting } = useGuidedFlowStarters(close);

  const busy = creating !== null || starting !== null;
  const blankEntries = useMemo(
    () =>
      entries.filter(
        (entry) =>
          !PROMOTED_BLANK_KEYS.has(entry.key) &&
          (workbenchLayout || entry.key !== "image")
      ),
    [entries, workbenchLayout]
  );

  // Switching views swaps the rows under the focused one. Put focus back on
  // the first enabled row so arrow keys keep working.
  const listRef = useRef<HTMLUListElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const first = listRef.current?.querySelector<HTMLElement>(
      '[role="menuitem"]:not(.Mui-disabled)'
    );
    first?.focus();
  }, [open, view]);

  const handleOpenExamples = useCallback(() => {
    openPageTab("examples");
    close();
  }, [close]);

  const backRow = (
    <MenuItemPrimitive
      key="back"
      label={t("batch2_0.back")}
      icon={<ArrowBackRoundedIcon fontSize="small" />}
      onClick={() => setView(view === "blank" ? "root" : "blank")}
      dividerAfter
    />
  );

  const renderRootStarter = ({
    key,
    copyKey,
    icon,
    pending,
    onClick
  }: {
    key: string;
    copyKey: string;
    icon: ReactNode;
    pending: boolean;
    onClick: () => void;
  }) => {
    const copy = ROOT_STARTER_COPY[copyKey];
    return (
      <MenuItemPrimitive
        key={key}
        label={t(copy.labelKey, copy.labelDefault)}
        icon={pending ? <LoadingSpinner size="small" /> : icon}
        secondary={
          pending
            ? t("batch2_0.creating")
            : t(copy.secondaryKey, copy.secondaryDefault)
        }
        onClick={onClick}
        disabled={busy}
      />
    );
  };

  const renderGuidedStarter = (id: string) => {
    const starter = starters.find((entry) => entry.id === id);
    if (!starter) return [];
    return [
      renderRootStarter({
        key: `starter-${id}`,
        copyKey: id,
        icon: starter.icon,
        pending: starting === starter.id,
        onClick: () => void starter.start()
      })
    ];
  };

  const renderCatalogStarter = (
    entryKey: string,
    copyKey: string,
    creatingLabel: string,
    iconOverride?: ReactNode
  ) => {
    const entry = entries.find((item) => item.key === entryKey);
    if (!entry?.create) return [];
    const create = entry.create;
    return [
      renderRootStarter({
        key: `starter-${copyKey}`,
        copyKey,
        icon: iconOverride ?? entry.icon,
        pending: creating === creatingLabel,
        onClick: () => void create()
      })
    ];
  };

  const blankSubmenuRow = (
    <MenuItemPrimitive
      key="blank-submenu"
      label={t("simple_entry.newMenu.blankLabel", "Blank document")}
      icon={<DescriptionOutlinedIcon fontSize="small" />}
      secondary={
        workbenchLayout
          ? t(
              "simple_entry.newMenu.blankTypesSecondary",
              "Sketch, text, 3D model, script"
            )
          : t(
              "simple_entry.newMenu.blankTypesCompactSecondary",
              "Text, 3D model, script, skill"
            )
      }
      hasSubmenu
      onClick={() => setView("blank")}
      disabled={busy}
    />
  );

  const examplesRow = (
    <MenuItemPrimitive
      key="start-from-example"
      className="open-menu-example-row"
      label={t("simple_entry.newMenu.startFromExample", "Start from an example")}
      icon={<ExploreOutlinedIcon fontSize="small" />}
      onClick={handleOpenExamples}
      disabled={busy}
    />
  );

  const buildRootItems = (): ReactNode[] => {
    if (workbenchLayout) {
      return [
        ...renderGuidedStarter("image"),
        ...renderGuidedStarter("entity"),
        ...renderCatalogStarter("video", "timeline", "timeline"),
        ...renderGuidedStarter("storyboard"),
        ...renderCatalogStarter(
          "workflow",
          "workflow",
          "workflow",
          <AccountTreeOutlinedIcon fontSize="small" />
        ),
        ...renderGuidedStarter("app"),
        ...renderGuidedStarter("game"),
        ...renderCatalogStarter("chat", "chat", "chat"),
        <Divider key="blank-divider" />,
        blankSubmenuRow,
        <Divider key="examples-divider" />,
        examplesRow
      ];
    }

    const items: ReactNode[] = [
      ...renderGuidedStarter("image"),
      ...renderCatalogStarter("chat", "chat", "chat"),
      ...renderGuidedStarter("storyboard"),
      ...renderGuidedStarter("app"),
      ...renderCatalogStarter("image", "sketch", "sketch"),
      <Divider key="more-formats-divider" />,
      <MenuItemPrimitive
        key="more-formats-toggle"
        label={t("simple_entry.newMenu.moreFormats", "More formats")}
        icon={
          showMoreFormats ? (
            <ExpandLessOutlinedIcon fontSize="small" />
          ) : (
            <ExpandMoreOutlinedIcon fontSize="small" />
          )
        }
        secondary={
          showMoreFormats
            ? undefined
            : t(
                "simple_entry.newMenu.moreFormatsSecondary",
                "Workflow, timeline, game, reference, blank document"
              )
        }
        onClick={() => setShowMoreFormats((expanded) => !expanded)}
        disabled={busy}
      />
    ];

    if (showMoreFormats) {
      items.push(
        ...renderGuidedStarter("entity"),
        ...renderCatalogStarter("video", "timeline", "timeline"),
        ...renderCatalogStarter(
          "workflow",
          "workflow",
          "workflow",
          <AccountTreeOutlinedIcon fontSize="small" />
        ),
        ...renderGuidedStarter("game"),
        blankSubmenuRow
      );
    }

    items.push(<Divider key="examples-divider" />, examplesRow);
    return items;
  };

  return (
    <ContextMenu
      open={open}
      anchorEl={anchorEl}
      onClose={close}
      anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
      transformOrigin={{ vertical: "top", horizontal: "left" }}
      maxHeight={menuMaxHeight(anchorEl)}
      paperSx={{
        width: SUBMENU_WIDTH,
        maxWidth: SUBMENU_MAX_WIDTH,
        borderRadius: BORDER_RADIUS.xl,
        "& .MuiList-root": {
          p: SPACING.sm
        },
        "& .menu-item-primitive": {
          py: SPACING.sm,
          px: SPACING.md,
          mx: SPACING.none,
          borderRadius: BORDER_RADIUS.md,
          gap: SPACING.md
        },
        "& .open-menu-example-row": {
          minHeight: CONTROL.height.xl
        },
        "& .MuiDivider-root": {
          my: SPACING.sm,
          mx: SPACING.xs
        }
      }}
      slotProps={{
        list: {
          ref: listRef
        }
      }}
    >
      {view === "root" && buildRootItems()}
      {view === "blank" && [
        backRow,
        ...blankEntries.map((entry) => (
          <MenuItemPrimitive
            key={`blank-${entry.key}`}
            label={entry.menuLabel}
            icon={entry.icon}
            hasSubmenu={entry.submenu === "texts"}
            onClick={() =>
              entry.submenu === "texts"
                ? setView("texts")
                : void entry.create?.()
            }
            disabled={busy}
          />
        ))
      ]}

      {view === "texts" && [
        backRow,
        ...TEXT_FILE_TEMPLATES.map((template) => (
          <MenuItemPrimitive
            key={template.filename}
            label={template.label}
            onClick={() => void createTextFile(template)}
            disabled={busy}
          />
        ))
      ]}
    </ContextMenu>
  );
};

export default OpenMenu;
