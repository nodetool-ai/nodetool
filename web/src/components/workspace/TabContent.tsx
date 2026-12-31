import React, { memo, Suspense } from "react";
import { useTranslation } from "react-i18next";
import useGlobalChatStore from "../../stores/GlobalChatStore";
import { CREATE_REF, type WorkspaceTab } from "../../stores/WorkspaceTabsStore";
import { FlexColumn, LoadingSpinner } from "../ui_primitives";
import { isPageTabKey } from "./pageTabs";
import DocumentFileNotice from "./DocumentFileNotice";
import { inferMediaCategory } from "../chat/generation/extractGenerationTurns";
import type { Message } from "../../stores/ApiTypes";
import "./TabContent.css";

const NO_MESSAGES: Message[] = [];

/** The tab types whose document is a file in the project folder. */
const FILE_DOCUMENT_TYPES = ["workflow", "timeline", "storyboard", "script", "application", "jsscript", "sketch"] as const;

const isFileDocumentTab = (
  type: WorkspaceTab["type"]
): type is (typeof FILE_DOCUMENT_TYPES)[number] =>
  (FILE_DOCUMENT_TYPES as readonly string[]).includes(type);

// One surface per document type, each behind its own chunk. Imported eagerly
// they landed in the workspace chunk together — opening the app downloaded the
// node editor, Monaco, Lexical, three.js, wavesurfer and the app builder before
// showing an empty workspace. A tab only needs the surface for its own type,
// and the common case (no tabs open) needs none of them.
const WorkflowEditorSurface = React.lazy(() => import("./WorkflowEditorSurface"));
const ImageSurface = React.lazy(() => import("./ImageSurface"));
const SvgSurface = React.lazy(() => import("./SvgSurface"));
const SketchSurface = React.lazy(() => import("./SketchSurface"));
const CanvasSurface = React.lazy(() => import("./CanvasSurface"));
const TextSurface = React.lazy(() => import("./TextSurface"));
const DocumentSurface = React.lazy(() => import("./DocumentSurface"));
const Model3DSurface = React.lazy(() => import("./Model3DSurface"));
const AudioSurface = React.lazy(() => import("./AudioSurface"));
const TimelineSurface = React.lazy(() => import("./TimelineSurface"));
const StoryboardSurface = React.lazy(() => import("./StoryboardSurface"));
const ScriptSurface = React.lazy(() => import("./ScriptSurface"));
const JsScriptSurface = React.lazy(() => import("./JsScriptSurface"));
const SkillSurface = React.lazy(() => import("./SkillSurface"));
const ApplicationSurface = React.lazy(() => import("./ApplicationSurface"));
const ExampleAppSurface = React.lazy(() => import("./ExampleAppSurface"));
const GameSurface = React.lazy(() => import("./GameSurface"));
const ChatSurface = React.lazy(() => import("./ChatSurface"));
const PageSurface = React.lazy(() => import("./PageSurface"));
const WorkspaceFileSurface = React.lazy(
  () => import("./WorkspaceFileSurface")
);
const ProjectListSurface = React.lazy(
  () => import("../projects/ProjectListSurface")
);
const NewProjectSurface = React.lazy(
  () => import("../projects/NewProjectSurface")
);
const CreateSurface = React.lazy(() => import("../create/CreateSurface"));
const EntitySurface = React.lazy(() => import("./EntitySurface"));

/**
 * A thread opened as a chat tab by a caller that did not check its kind: a
 * Create session still opens as Create. So does a media thread from before
 * Create sessions, one whose prompts were all generation requests: its earlier
 * takes come from its messages, and new takes are tagged with its id.
 */
const ThreadSurface = ({ tab, active }: { tab: WorkspaceTab; active: boolean }) => {
  const kind = useGlobalChatStore((state) => state.threads[tab.ref]?.kind);
  const mediaCategory = useGlobalChatStore((state) =>
    inferMediaCategory(state.messageCache[tab.ref] ?? NO_MESSAGES)
  );
  if (kind === "create") {
    return <CreateSurface sessionId={tab.ref} projectId={tab.projectId} />;
  }
  if (mediaCategory) {
    return (
      <CreateSurface
        sessionId={tab.ref}
        projectId={tab.projectId}
        mediaThreadKind={mediaCategory}
      />
    );
  }
  return <ChatSurface refId={tab.ref} active={active} />;
};

interface TabContentProps {
  tab: WorkspaceTab;
  active: boolean;
}

const surfaceFor = (tab: WorkspaceTab, active: boolean) => {
  switch (tab.type) {
    case "workflow":
      return (
        <WorkflowEditorSurface
          workflowId={tab.ref}
          mode={tab.mode}
          active={active}
          tab={tab}
        />
      );
    case "image":
      return (
        <ImageSurface refId={tab.ref} mode={tab.mode} active={active} tab={tab} />
      );
    case "svg":
      return (
        <SvgSurface refId={tab.ref} mode={tab.mode} active={active} tab={tab} />
      );
    case "sketch":
      return (
        <SketchSurface refId={tab.ref} mode={tab.mode} active={active} tab={tab} />
      );
    case "canvas":
      return (
        <CanvasSurface refId={tab.ref} mode={tab.mode} active={active} tab={tab} />
      );
    case "document":
      return <DocumentSurface tab={tab} />;
    case "text":
      return (
        <TextSurface refId={tab.ref} mode={tab.mode} active={active} tab={tab} />
      );
    case "model3d":
      return (
        <Model3DSurface refId={tab.ref} mode={tab.mode} active={active} tab={tab} />
      );
    case "audio":
      return (
        <AudioSurface refId={tab.ref} mode={tab.mode} active={active} tab={tab} />
      );
    case "timeline":
      return (
        <TimelineSurface
          refId={tab.ref}
          mode={tab.mode}
          active={active}
          tab={tab}
        />
      );
    case "storyboard":
      return (
        <StoryboardSurface
          refId={tab.ref}
          mode={tab.mode}
          active={active}
          tab={tab}
        />
      );
    case "script":
      return (
        <ScriptSurface refId={tab.ref} mode={tab.mode} active={active} tab={tab} />
      );
    case "jsscript":
      return (
        <JsScriptSurface
          refId={tab.ref}
          mode={tab.mode}
          active={active}
          tab={tab}
        />
      );
    case "skill":
      return (
        <SkillSurface refId={tab.ref} mode={tab.mode} active={active} tab={tab} />
      );
    case "workspace-file":
      return (
        <WorkspaceFileSurface
          refId={tab.ref}
          mode={tab.mode}
          active={active}
          tab={tab}
        />
      );
    case "application":
      return <ApplicationSurface refId={tab.ref} mode={tab.mode} instanceId={tab.instanceId} selectedRunId={tab.selectedRunId} tab={tab} />;
    case "example-app":
      return <ExampleAppSurface slug={tab.ref} title={tab.title} tab={tab} />;
    case "game":
      return <GameSurface refId={tab.ref} active={active} mode={tab.mode} tab={tab} />;
    case "chat":
      return <ThreadSurface tab={tab} active={active} />;
    case "page":
      return isPageTabKey(tab.ref) ? <PageSurface pageKey={tab.ref} /> : null;
    case "project-list":
      return <ProjectListSurface />;
    case "project":
      // Old persisted overview tabs land on editor home.
      return <NewProjectSurface active={active} />;
    case "guided-flow":
      return (
        <NewProjectSurface
          flowRef={tab.ref}
          initialSetupTarget={tab.setupTarget}
          active={active}
        />
      );
    case "project-new":
      return <NewProjectSurface active={active} />;
    case "entity":
      return <EntitySurface refId={tab.ref} active={active} tab={tab} />;
    case "create":
      return (
        <CreateSurface
          sessionId={tab.ref === CREATE_REF ? null : tab.ref}
          projectId={tab.projectId}
        />
      );
    default: {
      // Exhaustiveness guard — a new WorkspaceTabType must add a case here.
      const exhaustive: never = tab.type;
      return exhaustive;
    }
  }
};

/**
 * Resolves a workspace tab's `(type, mode)` to its editor surface. Most types
 * delegate to a `{ refId, mode, active }` surface that wraps the existing
 * viewer/editor for that document type.
 *
 * Memoized because every open tab stays mounted: without it, one WorkspaceShell
 * render re-renders every surface at once. `WorkspaceTabsStore` replaces a tab
 * object only when that tab changes, so the shallow compare holds.
 */
const TabContent = ({ tab, active }: TabContentProps) => {
  const { t } = useTranslation();

  const surface = (
    <Suspense
      fallback={
        <LoadingSpinner text={t("i18n-next84.tabContent.loading")} />
      }
    >
      {surfaceFor(tab, active)}
    </Suspense>
  );
  // A document of these kinds is a file in the project folder. What is wrong
  // with the file shows above the editor. The wrapper is always there, so a
  // notice that comes and goes never remounts the editor.
  if (!isFileDocumentTab(tab.type)) {
    return surface;
  }
  return (
    <FlexColumn fullWidth fullHeight className="nt-web-tab-content-62a252-sx-1">
      <DocumentFileNotice
        type={tab.type}
        refId={tab.ref}
        projectId={tab.projectId}
      />
      {/* A flex column, like the tab layer: surfaces fill it with `flex: 1`,
          which a block box ignores, so a guided flow grew past the tab and
          its action row was clipped off the bottom. */}
      <FlexColumn
        className="nt-web-tab-content-62a252-sx-2"
      >
        {surface}
      </FlexColumn>
    </FlexColumn>
  );
};

export default memo(TabContent);
