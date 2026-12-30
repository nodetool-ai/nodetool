/**
 * The "new blank document" catalog: one list of creators, two renderings —
 * the `+ New` popover and the strip at the foot of the new-project surface.
 *
 * Each entry either creates its document straight away or names a submenu the
 * caller renders (text templates, storyboard examples), so both surfaces offer
 * the same set without either owning the creators. Generating media is not a
 * blank document: Image, Video and Read aloud open Create tabs from the
 * guided column, and `createSession` opens one in any mode.
 */

import { useCallback, useState, type ReactNode } from "react";
import AddOutlinedIcon from "@mui/icons-material/AddOutlined";
import ArticleOutlinedIcon from "@mui/icons-material/ArticleOutlined";
import DescriptionOutlinedIcon from "@mui/icons-material/DescriptionOutlined";
import ImageOutlinedIcon from "@mui/icons-material/ImageOutlined";
import CategoryOutlinedIcon from "@mui/icons-material/CategoryOutlined";
import MovieOutlinedIcon from "@mui/icons-material/MovieOutlined";
import SpaceDashboardOutlinedIcon from "@mui/icons-material/SpaceDashboardOutlined";
import DashboardOutlinedIcon from "@mui/icons-material/DashboardOutlined";
import DashboardCustomizeOutlinedIcon from "@mui/icons-material/DashboardCustomizeOutlined";
import ViewInArOutlinedIcon from "@mui/icons-material/ViewInArOutlined";
import ForumOutlinedIcon from "@mui/icons-material/ForumOutlined";
import DataObjectOutlinedIcon from "@mui/icons-material/DataObjectOutlined";
import RecordVoiceOverOutlinedIcon from "@mui/icons-material/RecordVoiceOverOutlined";
import AutoAwesomeOutlinedIcon from "@mui/icons-material/AutoAwesomeOutlined";
import HubOutlinedIcon from "@mui/icons-material/HubOutlined";
import FileUploadOutlinedIcon from "@mui/icons-material/FileUploadOutlined";
import CloudDownloadOutlinedIcon from "@mui/icons-material/CloudDownloadOutlined";
import { COMFY_RUN_MODE } from "@nodetool-ai/protocol";
import { comfyStarterGraph } from "../../lib/comfy/comfyStarterGraph";
import { starterCheckpointForTarget } from "../../hooks/useStartComfyWorkflow";
import type { Workflow } from "../../stores/ApiTypes";

import { useCreateTimeline } from "../../hooks/useTimelineSequence";
import {
  useCreateStoryboard,
  useInstallExampleStoryboard
} from "../../editor_host/storyboard/useStoryboards";
import { useCreateApplication } from "../../hooks/useApplications";
import { useCreateScript } from "../../editor_host/script/useScripts";
import { useCreateJsScript } from "../../editor_host/jsScript/useJsScripts";
import { useCreateSkill } from "../../hooks/skills/useSkills";
import { useTextDocumentImport } from "../../serverState/useTextDocumentTransfer";
import { useGoogleDocImportStore } from "../../stores/GoogleDocImportStore";
import { queryClient } from "../../queryClient";
import { useAssetStore } from "../../stores/AssetStore";
import { createServerCanvas } from "../creative_canvas/canvasPersistence";
import { useNotificationStore } from "../../stores/NotificationStore";
import { useWorkflowManager } from "../../contexts/WorkflowManagerContext";
import useGlobalChatStore from "../../stores/GlobalChatStore";
import type { CreateMode } from "../../stores/CreateViewStore";
import {
  creationProjectId,
  useWorkspaceTabsStore,
  type WorkspaceTabType
} from "../../stores/WorkspaceTabsStore";
import { newDocumentId } from "../../lib/newDocumentId";
import { openCreateSession } from "../create/openCreateSession";

/** Render a blank white PNG to seed a "New sketch" canvas asset. */
const createBlankImageFile = (): Promise<File> =>
  new Promise((resolve, reject) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1024;
    canvas.height = 1024;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      reject(new Error("Canvas 2D context unavailable"));
      return;
    }
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("Failed to render blank image"));
        return;
      }
      resolve(new File([blob], "Untitled.png", { type: "image/png" }));
    }, "image/png");
  });

/** The blank canvas a "New SVG" tab starts from. */
const BLANK_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" ' +
  'width="512" height="512">\n</svg>\n';

/**
 * Build a starter `.glb` (a single box, like a default cube) to seed a
 * "New 3D model" tab. Three.js is imported lazily so its weight only loads when
 * the user actually creates a model.
 */
const createBlankModelFile = async (): Promise<File> => {
  const [THREE, { createPrimitive }, { exportSceneToGlb }] = await Promise.all([
    import("three"),
    import("@nodetool-ai/model3d-editor/objectFactory"),
    import("@nodetool-ai/model3d-editor/exportGltf")
  ]);
  const scene = new THREE.Scene();
  const box = createPrimitive("box");
  box.name = "Box";
  scene.add(box);
  const blob = await exportSceneToGlb(scene);
  return new File([blob], "Untitled.glb", { type: "model/gltf-binary" });
};

/** The files "Import document" offers in the picker. */
const IMPORT_ACCEPT = ".docx,.pdf,.html,.htm,.txt";

/** Ask the user for one file. Resolves null when they cancel. */
const pickFile = (accept: string): Promise<File | null> =>
  new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.addEventListener("change", () => resolve(input.files?.[0] ?? null));
    input.addEventListener("cancel", () => resolve(null));
    input.click();
  });

export interface TextFileTemplate {
  label: string;
  filename: string;
  mimeType: string;
  content: string;
}

export const TEXT_FILE_TEMPLATES: readonly TextFileTemplate[] = [
  {
    label: "Markdown (.md)",
    filename: "Untitled.md",
    mimeType: "text/markdown",
    // Empty, not "# Untitled": a click after the seed heading put the caret
    // at its end, so the typed title joined it (study 7, A2-08).
    content: ""
  },
  {
    label: "JSON (.json)",
    filename: "Untitled.json",
    mimeType: "application/json",
    content: "{}\n"
  },
  {
    label: "YAML (.yaml)",
    filename: "Untitled.yaml",
    mimeType: "application/x-yaml",
    content: "---\n"
  },
  {
    label: "CSV (.csv)",
    filename: "Untitled.csv",
    mimeType: "text/csv",
    content: "Column 1\n"
  },
  {
    label: "TSV (.tsv)",
    filename: "Untitled.tsv",
    mimeType: "text/tab-separated-values",
    content: "Column 1\n"
  },
  {
    label: "Plain text (.txt)",
    filename: "Untitled.txt",
    mimeType: "text/plain",
    content: ""
  }
];

/** Entries whose second choice the caller renders. */
export type NewDocumentSubmenu = "texts" | "storyboards";

export interface NewDocumentEntry {
  key: string;
  /** The document, named — what the grid shows. */
  label: string;
  /** The same as an action — what the menu shows. */
  menuLabel: string;
  /** The tab this opens; the grid draws its glyph and color from the type. */
  type: WorkspaceTabType;
  icon: ReactNode;
  /** Set when the entry opens a submenu instead of creating immediately. */
  submenu?: NewDocumentSubmenu;
  create?: () => Promise<void>;
}

interface NewDocumentCatalogOptions {
  /**
   * The project created documents belong to. Defaults to whichever project is
   * open, so the `+ New` menu keeps filing into it; the new-project surface
   * passes the loose bucket, because its strip promises a loose tab.
   */
  projectId?: string;
}

export interface NewDocumentCatalog {
  entries: readonly NewDocumentEntry[];
  /** Start a chat. */
  createChat: () => Promise<void>;
  /** Open a new Create tab in `mode`. */
  createSession: (mode: CreateMode) => Promise<void>;
  createTextFile: (template: TextFileTemplate) => Promise<void>;
  createBlankStoryboard: () => Promise<void>;
  installStoryboardExample: (slug: string, name: string) => Promise<void>;
  /** Label of the creator in flight, if any — callers disable while it runs. */
  creating: string | null;
}

/**
 * The creators behind every "New X", each reporting failure as a toast rather
 * than a dead click. `onCreated` lets a caller close its own menu when one
 * succeeds.
 */
export const useNewDocumentCatalog = (
  options: NewDocumentCatalogOptions = {},
  onCreated?: () => void
): NewDocumentCatalog => {
  const [creating, setCreating] = useState<string | null>(null);

  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );
  const openTab = useWorkspaceTabsStore((state) => state.openForegroundTab);
  const openGlobalTab = useWorkspaceTabsStore((state) => state.openTab);
  const createNew = useWorkflowManager((state) => state.createNew);
  const createNewThread = useGlobalChatStore((state) => state.createNewThread);
  const createAsset = useAssetStore((state) => state.createAsset);
  const createTimeline = useCreateTimeline();
  const createStoryboard = useCreateStoryboard();
  const installExampleStoryboard = useInstallExampleStoryboard();
  const createApplication = useCreateApplication();
  const createScript = useCreateScript();
  const createJsScript = useCreateJsScript();
  const createSkill = useCreateSkill();
  const { importAsset } = useTextDocumentImport();

  const { projectId } = options;
  // Read at click time, not at render: a project opened after this mounted is
  // still the one a new document belongs to.
  const targetProject = useCallback(
    () => projectId ?? creationProjectId(),
    [projectId]
  );
  const createProjectAsset = useCallback(
    async (file: File, destinationProjectId: string) => {
      const asset = await createAsset(file, undefined, undefined, undefined, undefined, destinationProjectId);
      // Text files and sketches are listed under Documents and on home. The
      // server's asset change event does not arrive while the socket is
      // idle, so the new file stayed missing until a reload.
      void queryClient.invalidateQueries({ queryKey: [["documents"]] });
      void queryClient.invalidateQueries({ queryKey: [["projects"]] });
      return asset;
    },
    [createAsset]
  );

  const runCreate = useCallback(
    async (label: string, create: (destinationProjectId: string) => Promise<void>) => {
      setCreating(label);
      try {
        await create(targetProject());
        onCreated?.();
      } catch (error) {
        addNotification({
          type: "error",
          alert: true,
          content: `Could not create ${label}: ${
            error instanceof Error ? error.message : "unknown error"
          }`
        });
      } finally {
        setCreating(null);
      }
    },
    [addNotification, onCreated, targetProject]
  );

  const createCanvas = useCallback(
    () =>
      runCreate("canvas", async (destinationProjectId) => {
        const created = await createServerCanvas({
          title: "Untitled canvas",
          projectId: destinationProjectId
        });
        openTab({
          type: "canvas",
          ref: created.id,
          mode: "edit",
          title: created.title,
          projectId: destinationProjectId
        });
      }),
    [runCreate, openTab]
  );

  const createWorkflow = useCallback(
    () =>
      runCreate("workflow", async (destinationProjectId) => {
        const workflow = await createNew(destinationProjectId);
        openTab({
          type: "workflow",
          ref: workflow.id,
          mode: "edit",
          title: workflow.name,
          projectId: destinationProjectId
        });
      }),
    [runCreate, createNew, openTab]
  );

  const createComfyWorkflow = useCallback(
    () =>
      runCreate("Comfy workflow", async (destinationProjectId) => {
        const workflow = await createNew(destinationProjectId, {
          name: "New Comfy Workflow",
          run_mode: COMFY_RUN_MODE,
          graph: comfyStarterGraph({
            checkpoint: await starterCheckpointForTarget()
          }) as Workflow["graph"]
        });
        openTab({
          type: "workflow",
          ref: workflow.id,
          mode: "edit",
          title: workflow.name,
          projectId: destinationProjectId
        });
      }),
    [runCreate, createNew, openTab]
  );

  const createChat = useCallback(
    () =>
      runCreate("chat", async (destinationProjectId) => {
        const threadId = await createNewThread(undefined, undefined, {
          projectId: destinationProjectId
        });
        openTab({
          type: "chat",
          ref: threadId,
          mode: "view",
          title: "New chat",
          projectId: destinationProjectId
        });
      }),
    [runCreate, createNewThread, openTab]
  );

  const createTextFile = useCallback(
    (template: TextFileTemplate) =>
      runCreate("text file", async (destinationProjectId) => {
        const asset = await createProjectAsset(
          new File([template.content], template.filename, {
            type: template.mimeType
          }),
          destinationProjectId
        );
        openTab({
          type: "text",
          ref: asset.id,
          mode: "edit",
          title: asset.name || template.filename,
          projectId: destinationProjectId
        });
      }),
    [runCreate, createProjectAsset, openTab]
  );

  // A Markdown file that opens in the document editor (document editor PRD R6).
  const createDocument = useCallback(
    () =>
      createTextFile({
        label: "Document",
        filename: "Untitled.md",
        mimeType: "text/markdown",
        content: ""
      }),
    [createTextFile]
  );

  // A .docx, .pdf, .html or .txt file becomes a document beside its upload
  // (document editor PRD R17).
  const importDocument = useCallback(
    () =>
      runCreate("document", async (destinationProjectId) => {
        const file = await pickFile(IMPORT_ACCEPT);
        if (!file) return;
        const source = await createProjectAsset(file, destinationProjectId);
        const created = await importAsset(source.id, destinationProjectId);
        if (!created) throw new Error(`${file.name} could not be imported`);
      }),
    [runCreate, createProjectAsset, importAsset]
  );

  const importGoogleDoc = useCallback(async () => {
    useGoogleDocImportStore.getState().open(targetProject());
    onCreated?.();
  }, [onCreated, targetProject]);

  const createImage = useCallback(
    () =>
      runCreate("sketch", async (destinationProjectId) => {
        const asset = await createProjectAsset(await createBlankImageFile(), destinationProjectId);
        openTab({
          type: "image",
          ref: asset.id,
          mode: "edit",
          title: asset.name || "Untitled sketch",
          projectId: destinationProjectId
        });
      }),
    [runCreate, createProjectAsset, openTab]
  );

  const createSvg = useCallback(
    () =>
      runCreate("SVG", async (destinationProjectId) => {
        const asset = await createProjectAsset(
          new File([BLANK_SVG], "Untitled.svg", { type: "image/svg+xml" }),
          destinationProjectId
        );
        openTab({
          type: "svg",
          ref: asset.id,
          mode: "edit",
          title: asset.name || "Untitled.svg",
          projectId: destinationProjectId
        });
      }),
    [runCreate, createProjectAsset, openTab]
  );

  const createVideo = useCallback(
    () =>
      runCreate("timeline", async (destinationProjectId) => {
        const sequence = await createTimeline.mutateAsync({
          name: "Untitled timeline",
          projectId: destinationProjectId
        });
        openTab({
          type: "timeline",
          ref: sequence.id,
          mode: "edit",
          title: sequence.name || "Untitled timeline",
          projectId: sequence.projectId
        });
      }),
    [runCreate, createTimeline, openTab]
  );

  const createBlankStoryboard = useCallback(
    () =>
      runCreate("storyboard", async (destinationProjectId) => {
        const created = await createStoryboard.mutateAsync({
          name: "Untitled storyboard",
          projectId: destinationProjectId
        });
        openTab({
          type: "storyboard",
          ref: created.id,
          mode: "edit",
          title: created.name,
          projectId: created.projectId
        });
      }),
    [runCreate, createStoryboard, openTab]
  );

  const installStoryboardExample = useCallback(
    (slug: string, name: string) =>
      runCreate(name, async (destinationProjectId) => {
        const created = await installExampleStoryboard.mutateAsync({
          slug,
          projectId: destinationProjectId
        });
        openTab({
          type: "storyboard",
          ref: created.id,
          mode: "edit",
          title: created.name,
          projectId: created.projectId
        });
      }),
    [runCreate, installExampleStoryboard, openTab]
  );

  const createApp = useCallback(
    () =>
      runCreate("app", async (destinationProjectId) => {
        const created = await createApplication.mutateAsync({
          name: "Untitled app",
          description: "",
          projectId: destinationProjectId
        });
        openTab({
          type: "application",
          ref: created.id,
          mode: "edit",
          title: created.name,
          projectId: created.projectId
        });
      }),
    [runCreate, createApplication, openTab]
  );

  const createScriptDocument = useCallback(
    () =>
      runCreate("script", async (destinationProjectId) => {
        const created = await createScript.mutateAsync({
          name: "Untitled script",
          projectId: destinationProjectId
        });
        openTab({
          type: "script",
          ref: created.id,
          mode: "edit",
          title: created.name,
          projectId: created.projectId
        });
      }),
    [runCreate, createScript, openTab]
  );

  const createJsScriptDocument = useCallback(
    () =>
      runCreate("JS script", async (destinationProjectId) => {
        const created = await createJsScript.mutateAsync({
          name: "Untitled JS script",
          projectId: destinationProjectId
        });
        openTab({
          type: "jsscript",
          ref: created.id,
          mode: "edit",
          title: created.name,
          projectId: created.projectId
        });
      }),
    [runCreate, createJsScript, openTab]
  );

  const createSkillDocument = useCallback(
    () =>
      runCreate("skill", async () => {
        const created = await createSkill.mutateAsync({
          id: newDocumentId(),
          name: `skill-${Date.now().toString(36)}`,
          description: "A reusable skill for the NodeTool agent.",
          content:
            "# New skill\n\nDescribe what this skill does and when the agent should use it."
        });
        openGlobalTab({
          type: "skill",
          ref: created.id,
          mode: "edit",
          title: created.name || "Untitled skill"
        });
      }),
    [runCreate, createSkill, openGlobalTab]
  );

  const createSession = useCallback(
    (mode: CreateMode) =>
      runCreate("Create tab", async (destinationProjectId) => {
        await openCreateSession(destinationProjectId, { mode });
      }),
    [runCreate]
  );

  const createModel = useCallback(
    () =>
      runCreate("3D model", async (destinationProjectId) => {
        const asset = await createProjectAsset(await createBlankModelFile(), destinationProjectId);
        openTab({
          type: "model3d",
          ref: asset.id,
          mode: "edit",
          title: asset.name || "Untitled model",
          projectId: destinationProjectId
        });
      }),
    [runCreate, createProjectAsset, openTab]
  );

  const entries: NewDocumentEntry[] = [
    {
      key: "canvas",
      label: "Canvas",
      menuLabel: "New canvas",
      type: "canvas",
      icon: <SpaceDashboardOutlinedIcon fontSize="small" />,
      create: createCanvas
    },
    {
      key: "workflow",
      label: "Workflow",
      menuLabel: "New workflow",
      type: "workflow",
      icon: <AddOutlinedIcon fontSize="small" />,
      create: createWorkflow
    },
    {
      key: "comfy-workflow",
      label: "Comfy workflow",
      menuLabel: "New Comfy workflow",
      type: "workflow",
      icon: <HubOutlinedIcon fontSize="small" />,
      create: createComfyWorkflow
    },
    {
      key: "chat",
      label: "Chat",
      menuLabel: "New chat",
      type: "chat",
      icon: <ForumOutlinedIcon fontSize="small" />,
      create: createChat
    },
    {
      key: "document",
      label: "Document",
      menuLabel: "New document",
      type: "text",
      icon: <DescriptionOutlinedIcon fontSize="small" />,
      create: createDocument
    },
    {
      key: "import-document",
      label: "Imported document",
      menuLabel: "Import document…",
      type: "text",
      icon: <FileUploadOutlinedIcon fontSize="small" />,
      create: importDocument
    },
    {
      key: "google-doc",
      label: "Google Doc",
      menuLabel: "Import Google Doc…",
      type: "text",
      icon: <CloudDownloadOutlinedIcon fontSize="small" />,
      create: importGoogleDoc
    },
    {
      key: "text",
      label: "Text",
      menuLabel: "New text file…",
      type: "text",
      icon: <ArticleOutlinedIcon fontSize="small" />,
      submenu: "texts"
    },
    {
      key: "image",
      label: "Sketch",
      menuLabel: "New sketch",
      type: "image",
      icon: <ImageOutlinedIcon fontSize="small" />,
      create: createImage
    },
    {
      key: "svg",
      label: "SVG",
      menuLabel: "New SVG",
      type: "svg",
      icon: <CategoryOutlinedIcon fontSize="small" />,
      create: createSvg
    },
    {
      key: "video",
      label: "Timeline",
      menuLabel: "New timeline",
      type: "timeline",
      icon: <MovieOutlinedIcon fontSize="small" />,
      create: createVideo
    },
    {
      key: "storyboard",
      label: "Storyboard",
      menuLabel: "New storyboard…",
      type: "storyboard",
      icon: <DashboardOutlinedIcon fontSize="small" />,
      submenu: "storyboards"
    },
    {
      key: "app",
      label: "App",
      menuLabel: "New app",
      type: "application",
      icon: <DashboardCustomizeOutlinedIcon fontSize="small" />,
      create: createApp
    },
    {
      key: "script",
      label: "Script",
      menuLabel: "New script",
      type: "script",
      icon: <RecordVoiceOverOutlinedIcon fontSize="small" />,
      create: createScriptDocument
    },
    {
      key: "jsscript",
      label: "JS script",
      menuLabel: "New JS script",
      type: "jsscript",
      icon: <DataObjectOutlinedIcon fontSize="small" />,
      create: createJsScriptDocument
    },
    {
      key: "skill",
      label: "Skill",
      menuLabel: "New skill",
      type: "skill",
      icon: <AutoAwesomeOutlinedIcon fontSize="small" />,
      create: createSkillDocument
    },
    {
      key: "model3d",
      label: "3D model",
      menuLabel: "New 3D model",
      type: "model3d",
      icon: <ViewInArOutlinedIcon fontSize="small" />,
      create: createModel
    }
  ];

  return {
    entries,
    createChat,
    createSession,
    createTextFile,
    createBlankStoryboard,
    installStoryboardExample,
    creating
  };
};
