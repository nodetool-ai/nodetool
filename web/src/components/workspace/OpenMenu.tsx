import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import AddOutlinedIcon from "@mui/icons-material/AddOutlined";
import ArrowBackRoundedIcon from "@mui/icons-material/ArrowBackRounded";
import AutoAwesomeOutlinedIcon from "@mui/icons-material/AutoAwesomeOutlined";

import {
  ContextMenu,
  MenuItemPrimitive,
  FlexRow,
  Caption,
  Divider,
  ListSubheader,
  LoadingSpinner,
  SPACING
} from "../ui_primitives";
import { useExampleStoryboards } from "../../hooks/storyboard/useStoryboards";
import {
  TEXT_FILE_TEMPLATES,
  useNewDocumentCatalog,
  type NewDocumentSubmenu
} from "./newDocumentCatalog";
import { useGuidedFlowStarters } from "./useGuidedFlowStarters";
import { openPageTab } from "./openPageTab";
import { useEffectsGalleryStore } from "../../stores/EffectsGalleryStore";
import useOnboardingStore from "../../stores/OnboardingStore";
import { useSimpleMode } from "../../hooks/useSimpleMode";
import DescriptionOutlinedIcon from "@mui/icons-material/DescriptionOutlined";

/** The prototype root's four starters, as `simple_entry.newMenu.*` keys. */
const SIMPLE_PICKS: Record<string, string> = {
  image: "image",
  entity: "reference",
  storyboard: "scene",
  app: "tool"
};

interface OpenMenuProps {
  anchorEl: HTMLElement | null;
  open: boolean;
  onClose: () => void;
}

type MenuView = "root" | "blank" | "guided" | NewDocumentSubmenu;

/** The menu's width, and its room at most, in px. */
const MENU_WIDTH = 320;
const MENU_MAX_WIDTH = 340;
/**
 * From `md` up, the root view sets its two sections side by side: guided
 * flows on the left, blank documents on the right. One column of 21 rows was
 * taller than a 1280×800 window and cut "New 3D model" off with no cue that
 * it scrolled (UX study 7). Side by side, every row fits at 1280×720.
 */
/**
 * A phone gets the full screen width less the popover's 16px edge margin
 * (MUI's `marginThreshold`). At 320px the menu hung off the + New button and
 * left a strip of page showing on the left.
 */
const PHONE_WIDTH = "calc(100vw - 32px)";
const SUBMENU_WIDTH = { xs: PHONE_WIDTH, sm: MENU_WIDTH };
const SUBMENU_MAX_WIDTH = { xs: PHONE_WIDTH, sm: MENU_MAX_WIDTH };
const ROOT_WIDTH = { xs: PHONE_WIDTH, sm: MENU_WIDTH, md: MENU_WIDTH * 2 };
const ROOT_MAX_WIDTH = { xs: PHONE_WIDTH, sm: MENU_MAX_WIDTH, md: MENU_MAX_WIDTH * 2 };
const ROOT_LIST_SX = {
  columnCount: { xs: 1, md: 2 },
  columnGap: 0,
  "& > *": { breakInside: "avoid" },
  "& > .open-menu-blank-section": { breakBefore: { md: "column" } },
  "& > .open-menu-section-divider": { display: { md: "none" } }
} as const;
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
 * The `[+]` menu for the workspace tab bar. Two sections: the guided
 * creation flows (one click creates in the selected project and opens its
 * flow tab) and blank documents.
 * Starting a project lives on the project selector to the left of New.
 */
const OpenMenu = ({ anchorEl, open, onClose }: OpenMenuProps) => {
  const { t } = useTranslation();
  const simple = useSimpleMode();
  const [view, setView] = useState<MenuView>("root");

  const close = useCallback(() => {
    setView("root");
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
    createBlankStoryboard,
    installStoryboardExample,
    creating
  } = useNewDocumentCatalog({}, closeAfterCreate);
  const { starters, starting } = useGuidedFlowStarters(close);

  const busy = creating !== null || starting !== null;

  const { data: exampleData, isLoading: examplesLoading } =
    useExampleStoryboards(open && view === "storyboards");
  const exampleStoryboards = useMemo(() => exampleData ?? [], [exampleData]);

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

  const backRow = (
    <MenuItemPrimitive
      key="back"
      label={t("batch2_0.back")}
      icon={<ArrowBackRoundedIcon fontSize="small" />}
      onClick={() => setView("root")}
      dividerAfter
    />
  );

  // Every guided flow, the lipsync page and the effects gallery. Full mode
  // lists them at the top of the menu, simple mode under "More starters".
  const guidedRows = [
    // The item being started says so, as the New Project cards do, so
    // the disabled menu does not read as a dead click.
    ...starters.map((starter) => (
      <MenuItemPrimitive
        // Starter ids and blank-document keys overlap ("workflow",
        // "image", …); duplicate keys left guided rows behind in the
        // submenus.
        key={`guided-${starter.id}`}
        label={starter.title}
        icon={
          starting === starter.id ? (
            <LoadingSpinner size="small" />
          ) : (
            starter.icon
          )
        }
          secondary={
          starting === starter.id ? t("batch2_0.creating") : starter.description
        }
        onClick={() => void starter.start()}
        disabled={busy}
      />
    )),
    <MenuItemPrimitive key="lipsync" label={t("lipsync.title")} secondary={t("lipsync.subtitle")}
      icon={<AutoAwesomeOutlinedIcon fontSize="small" />} disabled={busy}
      onClick={() => { openPageTab("lipsync"); close(); }} />,
    // The gallery is a page, not a guided flow, so it has no starter.
    <MenuItemPrimitive
      key="guided-effects"
      label={t("pass3_32.projects.home.createCards.effects.title")}
      icon={<AutoAwesomeOutlinedIcon fontSize="small" />}
      secondary={t("pass3_32.projects.home.createCards.effects.description")}
      onClick={() => {
        useEffectsGalleryStore.getState().showAllEffects();
        openPageTab("effects");
        close();
      }}
      disabled={busy}
    />
  ];

  return (
    <ContextMenu
      open={open}
      anchorEl={anchorEl}
      onClose={close}
      anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
      transformOrigin={{ vertical: "top", horizontal: "left" }}
      maxHeight={menuMaxHeight(anchorEl)}
      paperSx={
        view === "root" && !simple
          ? { width: ROOT_WIDTH, maxWidth: ROOT_MAX_WIDTH }
          : { width: SUBMENU_WIDTH, maxWidth: SUBMENU_MAX_WIDTH }
      }
      slotProps={{
        list: {
          ref: listRef,
          sx: view === "root" && !simple ? ROOT_LIST_SX : undefined
        }
      }}
    >
      {simple && view === "root" && [
        ...["image", "entity", "storyboard", "app"].flatMap((id) => {
          const starter = starters.find((entry) => entry.id === id);
          if (!starter) return [];
          return [
            <MenuItemPrimitive key={`simple-${id}`} label={t(`simple_entry.newMenu.${SIMPLE_PICKS[id]}Label`)} icon={starter.icon}
              secondary={t(`simple_entry.newMenu.${SIMPLE_PICKS[id]}Secondary`)} onClick={() => void starter.start()} disabled={busy} />
          ];
        }),
        <Divider key="simple-divider" />,
        <MenuItemPrimitive key="simple-guided" label={t("simple_entry.newMenu.moreLabel")} icon={<AutoAwesomeOutlinedIcon fontSize="small" />}
          secondary={t("simple_entry.newMenu.moreSecondary")} hasSubmenu onClick={() => setView("guided")} />,
        <MenuItemPrimitive key="simple-blank" label={t("simple_entry.newMenu.blankLabel")} icon={<DescriptionOutlinedIcon fontSize="small" />}
          secondary={t("simple_entry.newMenu.blankSecondary")} hasSubmenu onClick={() => setView("blank")} />
      ]}
      {simple && view === "guided" && [backRow, ...guidedRows]}
      {simple && view === "blank" && [
        backRow,
        ...entries.map((entry) => (
          <MenuItemPrimitive key={`simple-blank-${entry.key}`} label={entry.menuLabel} icon={entry.icon}
            hasSubmenu={entry.submenu !== undefined}
            onClick={() => entry.submenu ? setView(entry.submenu) : void entry.create?.()} disabled={busy} />
        ))
      ]}
      {!simple && view === "root" && [
        <ListSubheader key="guided-label">{t("batch2_0.guidedFlows")}</ListSubheader>,
        ...guidedRows,
        <Divider key="blank-divider" className="open-menu-section-divider" />,
        <ListSubheader key="blank-label" className="open-menu-blank-section">
          {t("batch2_0.blankDocuments")}
        </ListSubheader>,
        ...entries.map((entry) => (
          <MenuItemPrimitive
            key={`blank-${entry.key}`}
            label={entry.menuLabel}
            icon={entry.icon}
            hasSubmenu={entry.submenu !== undefined}
            onClick={() =>
              entry.submenu ? setView(entry.submenu) : void entry.create?.()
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

      {view === "storyboards" && [
        backRow,
        <MenuItemPrimitive
          key="blank-storyboard"
          label={t("batch2_0.blankStoryboard")}
          icon={<AddOutlinedIcon fontSize="small" />}
          onClick={() => void createBlankStoryboard()}
          disabled={busy}
          dividerAfter
        />,
        examplesLoading && (
          <FlexRow key="loading" justify="center" sx={{ py: SPACING.md }}>
            <LoadingSpinner />
          </FlexRow>
        ),
        !examplesLoading && exampleStoryboards.length === 0 && (
          <Caption
            key="empty"
            color="secondary"
            sx={{ px: SPACING.lg, py: SPACING.sm }}
          >
            {t("batch2_0.noExampleStoryboards")}
          </Caption>
        ),
        ...exampleStoryboards.map((example) => (
          <MenuItemPrimitive
            key={example.slug}
            label={example.name}
            secondary={t("batch2_0.storyboardExampleShots", { count: example.shotCount })}
            onClick={() =>
              void installStoryboardExample(example.slug, example.name)
            }
            disabled={busy}
          />
        ))
      ]}
    </ContextMenu>
  );
};

export default OpenMenu;
