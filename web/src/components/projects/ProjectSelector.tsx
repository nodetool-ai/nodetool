import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent
} from "react";
import { useTranslation } from "react-i18next";
import { AddOutlinedIcon, FolderOutlinedIcon, HomeOutlinedIcon, ArrowForwardIcon } from "@nodetool-ai/ui/icons";

import ErrorBanner from "../support/ErrorBanner";
import {
  Box,
  Caption,
  CONTROL,
  ContextMenu,
  FieldDensityContext,
  FlexRow,
  InlineEditableText,
  MENU_ICON_SIZE,
  MenuItemPrimitive,
  Popover,
  SearchInput,
  SPACING,
  TruncatedText,
  getSpacingPx,
  LoadingSpinner
} from "../ui_primitives";
import {
  LOOSE_PROJECT_ID,
  PROJECT_LIST_REF,
  useWorkspaceTabsStore
} from "../../stores/WorkspaceTabsStore";
import { useProjectFolder } from "../../hooks/useProjectFolder";
import {
  useOpenNewProjectTab,
  useOpenProject,
  useProjects,
  useReconcileActiveProject
} from "../../hooks/useProjects";
import { useAuth } from "../../stores/useAuth";
import { trpc, trpcClient } from "../../trpc/client";
import { fileManagerKind } from "../../utils/platform";
import { menuMaxHeight } from "../workspace/OpenMenu";
import { revealLabelKey } from "../workspaces/projectFolderPaths";
import NewProjectDialog from "./NewProjectDialog";
import { PROJECT_COLOR, PROJECT_GLYPH } from "./projectIdentity";
import "./ProjectSelector.css";

/** A type glyph in a menu row's icon slot, centred so the labels align. */
const MenuGlyph = ({ glyph, color }: { glyph: string; color: string }) => (
  <Box
    component="span"
    aria-hidden
    style={{ width: MENU_ICON_SIZE, color }}
    className="nt-web-project-selector-ff8766-sx-1"
  >
    {glyph}
  </Box>
);

interface ProjectSelectorProps {
  inline?: boolean;
  /**
   * Mobile header variant: the button shows the project name, and the menu
   * leads with the project home, which has no button of its own on a phone.
   */
  mobile?: boolean;
}

const ProjectSelector = ({
  inline = false,
  mobile = false
}: ProjectSelectorProps) => {
  const { t } = useTranslation();
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const { data: projects, isPending, error } = useProjects();
  const openProject = useOpenProject();
  const openNewProjectTab = useOpenNewProjectTab();
  const authUserId = useAuth((state) => state.user?.id);
  const activeProjectId = useWorkspaceTabsStore(
    (state) => state.activeProjectId
  );
  const personalProjectId = useWorkspaceTabsStore(
    (state) => state.personalProjectId
  );
  const setActiveProjectId = useWorkspaceTabsStore(
    (state) => state.setActiveProjectId
  );
  const resolvePersonalProject = useWorkspaceTabsStore(
    (state) => state.resolvePersonalProject
  );

  const activeProject = projects?.find(
    (project) => project.id === activeProjectId
  );
  const activeTabTitle = useWorkspaceTabsStore((state) => {
    const tab = state.tabs.find((entry) => entry.id === state.activeTabId);
    return tab?.projectId === activeProjectId ? tab.title : undefined;
  });
  const name =
    activeProject?.name ??
    (activeProjectId === personalProjectId
      ? t("pass3_34.projects.selector.personal")
      : activeProjectId
        ? (activeTabTitle ?? t("pass3_34.projects.selector.project"))
        : t("pass3_34.projects.selector.personal"));
  const personalProject = projects?.find((project) => project.isPersonal);
  const resolvedPersonalId =
    personalProject?.id ??
    personalProjectId ??
    (authUserId ? `personal:${authUserId}` : null);
  useEffect(() => {
    if (resolvedPersonalId) resolvePersonalProject(resolvedPersonalId);
  }, [resolvePersonalProject, resolvedPersonalId]);
  useReconcileActiveProject(
    !isPending && !error ? projects : undefined,
    personalProject?.id ?? resolvedPersonalId
  );
  const openTab = useWorkspaceTabsStore((state) => state.openTab);
  const close = useCallback(() => {
    setOpen(false);
    setSearch("");
  }, []);

  const split = !inline && !mobile;
  const homeIsActive = useWorkspaceTabsStore((state) => {
    const tab = state.tabs.find((entry) => entry.id === state.activeTabId);
    return !tab || tab.type === "project-new";
  });
  const canRename = Boolean(activeProject && !activeProject.isPersonal);
  const trpcUtils = trpc.useUtils();
  const [renaming, setRenaming] = useState(false);
  const [renameMenuPosition, setRenameMenuPosition] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const [nameOverride, setNameOverride] = useState<{
    projectId: string;
    name: string;
  } | null>(null);
  const displayedName =
    nameOverride?.projectId === activeProjectId ? nameOverride.name : name;

  const commitRename = useCallback(
    async (newName: string) => {
      setRenaming(false);
      if (!activeProjectId || !activeProject || newName === activeProject.name) {
        return;
      }
      setNameOverride({ projectId: activeProjectId, name: newName });
      try {
        const updated = await trpcClient.projects.update.mutate({
          id: activeProjectId,
          name: newName
        });
        trpcUtils.projects.list.setData({}, (current) =>
          current?.map((project) =>
            project.id === activeProjectId ? updated : project
          )
        );
        void trpcUtils.projects.list.invalidate();
        void trpcUtils.projects.summaries.invalidate();
      } catch {
        // The list query still holds the previous name on a failed save.
      } finally {
        setNameOverride(null);
      }
    },
    [
      activeProject,
      activeProjectId,
      trpcUtils.projects.list,
      trpcUtils.projects.summaries
    ]
  );

  const selectPersonal = useCallback(() => {
    close();
    if (resolvedPersonalId) {
      void openProject({
        id: resolvedPersonalId,
        name: t("pass3_34.projects.selector.personal")
      }).then(
        (opened) => {
          if (opened && inline) openNewProjectTab();
        }
      );
    } else {
      setActiveProjectId(null);
    }
  }, [
    close,
    inline,
    openNewProjectTab,
    openProject,
    resolvedPersonalId,
    setActiveProjectId,
    t
  ]);

  const selectProject = useCallback(
    (project: { id: string; name: string }) => {
      close();
      void openProject(project).then((opened) => {
        if (opened && inline) openNewProjectTab();
      });
    },
    [close, inline, openNewProjectTab, openProject]
  );

  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const openNewProject = useCallback(() => {
    close();
    setNewProjectOpen(true);
  }, [close]);
  const closeNewProject = useCallback(() => setNewProjectOpen(false), []);

  // The rail has no Projects icon: the full projects page opens from here.
  const openAllProjects = useCallback(() => {
    close();
    openTab({
      type: "project-list",
      ref: PROJECT_LIST_REF,
      mode: "view",
      title: t("pass3_34.projects.rail.projects")
    });
  }, [close, openTab, t]);

  const openProjectHome = useCallback(() => {
    close();
    openNewProjectTab();
  }, [close, openNewProjectTab]);

  const effectiveProjectId =
    activeProjectId && activeProjectId !== LOOSE_PROJECT_ID
      ? activeProjectId
      : (resolvedPersonalId ?? "");
  const { folder: activeProjectFolder } = useProjectFolder(effectiveProjectId);
  const revealPath = activeProjectFolder?.path ?? null;
  const canRevealFolder = Boolean(
    !inline && !mobile && revealPath && window.api?.showItemInFolder
  );
  const revealProjectFolder = useCallback(() => {
    close();
    if (revealPath) {
      void window.api?.showItemInFolder?.(revealPath);
    }
  }, [close, revealPath]);

  const needle = search.trim().toLowerCase();
  const visibleProjects = (projects ?? []).filter(
    (project) =>
      !project.isPersonal && project.name.toLowerCase().includes(needle)
  );
  const searchLabel = t("pass3_34.projects.selector.searchProjects");

  const projectsListRef = useRef<HTMLUListElement>(null);
  const firstItem = (list: HTMLUListElement | null) =>
    list?.querySelector<HTMLElement>('[role="menuitem"]') ?? null;

  // The search field sits outside the list, so the menu's type-ahead
  // cannot take its keystrokes. Arrow down steps into the project list.
  const handleSearchKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key !== "ArrowDown") return;
      const target = firstItem(projectsListRef.current);
      if (!target) return;
      event.preventDefault();
      target.focus();
    },
    []
  );

  // Bring the current project into view when the menu opens.
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      projectsListRef.current
        ?.querySelector(".nt-menu-item--selected, [data-selected], .Mui-selected")
        ?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  // A new query starts the list at its first match.
  useEffect(() => {
    projectsListRef.current?.scrollTo({ top: 0 });
  }, [needle]);

  const projectHomeItem = (
    <MenuItemPrimitive
      label={t("pass3_34.projects.selector.projectHome")}
      icon={<HomeOutlinedIcon />}
      onClick={openProjectHome}
    />
  );

  const projectsColumn = (
    <Box
      component="ul"
      role="menu"
      ref={projectsListRef}
      className="nt-menu-list nt-project-selector-menu-list"
      aria-label={t("pass3_34.projects.selector.projects")}
    >
      {!inline && (
        <li className="nt-menu-group-header" role="presentation">{t("pass3_34.projects.selector.projects")}</li>
      )}
      {mobile && projectHomeItem}
      {!inline && (
        <MenuItemPrimitive
          label={t("pass3_34.projects.selector.newProject")}
          icon={<AddOutlinedIcon />}
          onClick={openNewProject}
          color="primary"
          dividerAfter
        />
      )}
      <MenuItemPrimitive
        label={t("pass3_34.projects.selector.personal")}
        className="project-menu-item"
        icon={<MenuGlyph glyph={PROJECT_GLYPH} color={PROJECT_COLOR} />}
        selected={
          activeProjectId === resolvedPersonalId ||
          activeProjectId === null ||
          activeProjectId === LOOSE_PROJECT_ID
        }
        onClick={selectPersonal}
      />
      {isPending && (
        <LoadingSpinner
          size="small"
          text={t("pass3_34.projects.selector.loadingProjects")}
        />
      )}
      {error && (
        <ErrorBanner
          className="nt-web-project-selector-ff8766-sx-2"
          report={{
            source: "operation-failure",
            summary: t("pass3_34.projects.selector.projectListLoadFailed"),
            errorText: error.message
          }}
        >
          {t("pass3_34.projects.selector.couldNotLoadProjects")}
        </ErrorBanner>
      )}
      {visibleProjects.map((project) => (
        <MenuItemPrimitive
          key={project.id}
          label={project.name}
          className="project-menu-item"
          icon={<MenuGlyph glyph={PROJECT_GLYPH} color={PROJECT_COLOR} />}
          selected={project.id === activeProjectId}
          onClick={() => selectProject(project)}
        />
      ))}
      {!isPending && !error && visibleProjects.length === 0 && (
        <Caption className="nt-web-project-selector-ff8766-sx-3">
          {needle
            ? t("pass3_34.projects.selector.noMatchingProjects")
            : t("pass3_34.projects.selector.noNamedProjects")}
        </Caption>
      )}
      {canRevealFolder && (
        <MenuItemPrimitive
          label={t(revealLabelKey(fileManagerKind()))}
          icon={<FolderOutlinedIcon />}
          onClick={revealProjectFolder}
          dividerBefore
        />
      )}
      {!inline && (
        <MenuItemPrimitive
          label={t("pass3_34.projects.selector.allProjects")}
          icon={<ArrowForwardIcon />}
          onClick={openAllProjects}
        />
      )}
    </Box>
  );

  return (
    <FlexRow
      align="stretch"
      className={[
        "project-selector",
        inline ? "project-selector--inline" : "",
        mobile ? "project-selector--mobile" : "",
        split && homeIsActive ? "home-active" : ""
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {split ? (
        <>
          {renaming ? (
            <div className="selector-rename">
              <InlineEditableText
                className="selector-rename-input"
                ariaLabel={t("i18n-next51.tabBar.projectName")}
                value={displayedName}
                editing
                onEditingChange={setRenaming}
                onCommit={(next) => void commitRename(next)}
                onCancel={() => setRenaming(false)}
              />
            </div>
          ) : (
            <button
              type="button"
              className="selector-home"
              aria-label={t("pass3_34.projects.selector.openProjectHome", {
                name: displayedName
              })}
              aria-current={homeIsActive ? "page" : undefined}
              onClick={openNewProjectTab}
              onDoubleClick={() => {
                if (canRename) setRenaming(true);
              }}
              onContextMenu={(event) => {
                if (!canRename) return;
                event.preventDefault();
                setRenameMenuPosition({ x: event.clientX, y: event.clientY });
              }}
            >
              <HomeOutlinedIcon
                className="selector-home-icon"
                aria-hidden
                fontSize="small"
              />
              <TruncatedText component="span" className="selector-name">
                {displayedName}
              </TruncatedText>
            </button>
          )}
          <button
            ref={anchorRef}
            type="button"
            className="selector-menu-button"
            aria-haspopup="menu"
            aria-expanded={open}
            aria-label={t("pass3_34.projects.selector.selectProject")}
            onClick={() => setOpen((value) => !value)}
          >
            <span aria-hidden>▾</span>
          </button>
          <ContextMenu
            open={renameMenuPosition !== null}
            position={renameMenuPosition}
            onClose={() => setRenameMenuPosition(null)}
          >
            <MenuItemPrimitive
              label={t("i18n-next51.tabBar.rename")}
              onClick={() => {
                setRenameMenuPosition(null);
                setRenaming(true);
              }}
            />
          </ContextMenu>
        </>
      ) : (
        <button
          ref={anchorRef}
          type="button"
          className="selector-button"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={t("pass3_34.projects.selector.selectedProject", {
            name
          })}
          onClick={() => setOpen((value) => !value)}
        >
          <span className="selector-glyph" aria-hidden>
            {PROJECT_GLYPH}
          </span>
          <TruncatedText
            component="span"
            className="selector-name nt-web-project-selector-ff8766-sx-4"
           
          >
            {name}
          </TruncatedText>
          <span className="selector-caret" aria-hidden>
            ▾
          </span>
        </button>
      )}
      <Popover
        open={open}
        anchorEl={anchorRef.current}
        onClose={close}
        paperSx={{
          width: getSpacingPx(80),
          maxWidth: `calc(100vw - ${getSpacingPx(SPACING.xxxl)})`,
          maxHeight: open ? menuMaxHeight(anchorRef.current) : undefined,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          "& .project-menu-item .MuiListItemText-primary": {
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap"
          },
          // Finger-sized rows on touch screens.
          "@media (pointer: coarse)": {
            "& .MuiMenuItem-root": { minHeight: CONTROL.height.xl }
          }
        }}
      >
        <Box className="nt-web-project-selector-ff8766-sx-5">
          <FieldDensityContext.Provider value={mobile ? "normal" : "compact"}>
            <SearchInput
              value={search}
              onChange={setSearch}
              // A phone's search field is too narrow for the full label; the
              // accessible name keeps it.
              placeholder={
                mobile ? t("pass3_34.projects.selector.searchShort") : searchLabel
              }
              ariaLabel={searchLabel}
              autoFocus
              fullWidth
              onKeyDown={handleSearchKeyDown}
            />
          </FieldDensityContext.Provider>
        </Box>
        <Box
          className="nt-web-project-selector-ff8766-sx-6"
        >
          {projectsColumn}
        </Box>
      </Popover>
      <NewProjectDialog open={newProjectOpen} onClose={closeNewProject} />
    </FlexRow>
  );
};

export default ProjectSelector;
