/** @jsxImportSource @emotion/react */
import GridViewOutlinedIcon from "@mui/icons-material/GridViewOutlined";
/**
 * Left-panel sidebar (top-level) and node-browser sub-tabs.
 *
 *  - `LEFT_PANEL_TOP_LEVEL`: one icon per top-level view shown in
 *    the vertical rail.
 *  - `NODE_SUBCATEGORIES`: tile-grid sub-tabs nested inside the
 *    "Nodes" view. Each filters MetadataStore down to a node family. Media
 *    families are split into non-AI (processing/editing) and AI (model)
 *    variants — e.g. "Image" vs "Image AI".
 *
 * Order in each array drives display order.
 */
import type { ReactNode } from "react";
import type { DocsTopic } from "./docsLinks";
import AppsIcon from "@mui/icons-material/Apps";
import HistoryIcon from "@mui/icons-material/History";
import GridViewIcon from "@mui/icons-material/GridView";
import SettingsIcon from "@mui/icons-material/Settings";
import StarIcon from "@mui/icons-material/Star";
import ImageIcon from "@mui/icons-material/Image";
import MovieIcon from "@mui/icons-material/Movie";
import BrushOutlinedIcon from "@mui/icons-material/BrushOutlined";
import DashboardOutlinedIcon from "@mui/icons-material/DashboardOutlined";
import DashboardCustomizeOutlinedIcon from "@mui/icons-material/DashboardCustomizeOutlined";
import DataObjectOutlinedIcon from "@mui/icons-material/DataObjectOutlined";
import RecordVoiceOverOutlinedIcon from "@mui/icons-material/RecordVoiceOverOutlined";
import AudiotrackIcon from "@mui/icons-material/Audiotrack";
import ViewInArIcon from "@mui/icons-material/ViewInAr";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import SmartToyIcon from "@mui/icons-material/SmartToy";
import LoginIcon from "@mui/icons-material/Login";
import CallSplitIcon from "@mui/icons-material/CallSplit";
import HubIcon from "@mui/icons-material/Hub";
import PermMediaOutlinedIcon from "@mui/icons-material/PermMediaOutlined";
import CollectionsOutlinedIcon from "@mui/icons-material/CollectionsOutlined";
import ForumOutlinedIcon from "@mui/icons-material/ForumOutlined";
import PersonOutlineOutlinedIcon from "@mui/icons-material/PersonOutlineOutlined";
import FolderOutlinedIcon from "@mui/icons-material/FolderOutlined";
import MoreHorizIcon from "@mui/icons-material/MoreHoriz";
import ExploreOutlinedIcon from "@mui/icons-material/ExploreOutlined";

import type { NodeMetadata } from "../stores/ApiTypes";
import {
  getContentCardVariant,
  getPrimaryOutput
} from "../components/node_types/contentCardRegistry";
import { getRequiredSecretKeyForNamespace } from "../utils/nodeProvider";
import type { LeftPanelView, NodeCategoryId } from "../stores/PanelStore";

export interface LeftPanelTopLevelCategory {
  readonly id: LeftPanelView;
  readonly label: string;
  /** Concise 1-word label displayed beneath the icon on the desktop left rail. */
  readonly shortLabel?: string;
  readonly description: string;
  readonly docsTopic: DocsTopic;
  readonly icon: ReactNode;
}

export interface LeftPanelSection {
  readonly id: string;
  readonly label: string;
  readonly categories: readonly LeftPanelTopLevelCategory[];
}

interface NodeSubcategory {
  id: NodeCategoryId;
  label: string;
  icon: ReactNode;
  filter: (m: NodeMetadata) => boolean;
}

const primaryVariantIs =
  (...variants: string[]) =>
  (m: NodeMetadata): boolean => {
    const v = getContentCardVariant(getPrimaryOutput(m));
    return variants.includes(v);
  };

const isImageOutput = primaryVariantIs("image", "image_mask");
const isVideoOutput = primaryVariantIs("video");
const isAudioOutput = primaryVariantIs("audio");
const is3dOutput = primaryVariantIs("model_3d");

/**
 * Treat a node as "AI" when it runs a model: either the backend marked it
 * generative (`auto_save_asset` — set on TextToImage/ImageToImage/Upscale/
 * RemoveBackground/Relight and the fal/kie/replicate factories) or it lives
 * under a provider namespace that requires an API key (fal, replicate, openai,
 * huggingface, elevenlabs, …). Everything else (Resize, Blur, Trim, Normalize,
 * color grading, mesh repair, …) is local, deterministic processing.
 */
const isAiNode = (m: NodeMetadata): boolean =>
  m.auto_save_asset === true ||
  getRequiredSecretKeyForNamespace(m.namespace) !== null;

/** Definitions for direct and consolidated left-panel destinations. */
const LEFT_PANEL_CATEGORY_BY_ID: Readonly<
  Record<LeftPanelView, LeftPanelTopLevelCategory>
> = {
  documents: {
    id: "documents",
    label: "Documents",
    shortLabel: "Docs",
    description: "Browse every document in the current project.",
    docsTopic: "workflows",
    icon: <GridViewOutlinedIcon />
  },
  nodes: {
    id: "nodes",
    label: "Nodes",
    description: "Browse, search, and add nodes to the current workflow.",
    docsTopic: "nodes",
    icon: <HubIcon />
  },
  favorites: {
    id: "favorites",
    label: "Favorite nodes",
    description: "Find nodes that you saved as favorites.",
    docsTopic: "nodes",
    icon: <StarIcon />
  },
  history: {
    id: "history",
    label: "Recent nodes",
    description: "Reuse nodes that you added recently.",
    docsTopic: "nodes",
    icon: <HistoryIcon />
  },
  settings: {
    id: "settings",
    label: "Workflow settings",
    description: "Edit settings for the current workflow.",
    docsTopic: "workflows",
    icon: <SettingsIcon />
  },
  workflows: {
    id: "workflows",
    label: "Workflows",
    description: "Open, create, and manage workflows.",
    docsTopic: "workflows",
    icon: <GridViewIcon />
  },
  apps: {
    id: "apps",
    label: "Apps",
    description: "Build and open user-facing apps from workflows.",
    docsTopic: "apps",
    icon: <DashboardCustomizeOutlinedIcon />
  },
  chats: {
    id: "chats",
    label: "Chats",
    description: "Open and create saved AI conversations.",
    docsTopic: "chat",
    icon: <ForumOutlinedIcon />
  },
  sketches: {
    id: "sketches",
    label: "Sketches",
    description: "Create and edit images.",
    docsTopic: "sketches",
    icon: <BrushOutlinedIcon />
  },
  scripts: {
    id: "scripts",
    label: "Scripts",
    description: "Create and manage narrative or production scripts.",
    docsTopic: "scripts",
    icon: <RecordVoiceOverOutlinedIcon />
  },
  storyboards: {
    id: "storyboards",
    label: "Storyboards",
    description: "Plan sequences as ordered visual scenes.",
    docsTopic: "storyboards",
    icon: <DashboardOutlinedIcon />
  },
  entities: {
    id: "entities",
    label: "References",
    shortLabel: "Refs",
    description:
      "Reusable characters, locations, styles, and props for prompts and shots.",
    docsTopic: "storyboards",
    icon: <PersonOutlineOutlinedIcon />
  },
  examples: {
    id: "examples",
    label: "Examples",
    description: "Open the Examples tab to start from a shipped example.",
    docsTopic: "templates",
    icon: <ExploreOutlinedIcon />
  },
  timelines: {
    id: "timelines",
    label: "Timelines",
    description: "Arrange media and events over time.",
    docsTopic: "timelines",
    icon: <MovieIcon />
  },
  jsscripts: {
    id: "jsscripts",
    label: "JS scripts",
    description: "Create and manage reusable JavaScript code.",
    docsTopic: "scripts",
    icon: <DataObjectOutlinedIcon />
  },
  skills: {
    id: "skills",
    label: "Skills",
    description: "Reusable instructions that guide the assistant.",
    docsTopic: "agents",
    icon: <AutoAwesomeIcon />
  },
  assets: {
    id: "assets",
    label: "Assets",
    description: "Browse assets available in the current context.",
    docsTopic: "assets",
    icon: <PermMediaOutlinedIcon />
  },
  files: {
    id: "files",
    label: "Project files",
    description: "Browse the files in the project folder.",
    docsTopic: "workspaces",
    icon: <FolderOutlinedIcon />
  },
  library: {
    id: "library",
    label: "Library",
    description: "Browse assets in the current project.",
    docsTopic: "assets",
    icon: <CollectionsOutlinedIcon />
  },
  more: {
    id: "more",
    label: "More",
    description:
      "Open additional workflow, editor, and developer panels.",
    docsTopic: "workflows",
    icon: <MoreHorizIcon />
  }
};

/** Rail and panel names that use `simple_entry.rail.*` translation keys. */
export const RAIL_VIEW_LABEL_KEYS: Partial<Record<LeftPanelView, string>> = {
  storyboards: "scenes",
  files: "files"
};

/** Concise 1-word rail labels that use `simple_entry.railShort.*` translation keys. */
export const RAIL_SHORT_LABEL_KEYS: Partial<Record<LeftPanelView, string>> = {
  documents: "docs",
  entities: "refs"
};

/** Translation key suffixes under `i18n-cont-panels-12.left.categories` / `categoryDescriptions`. */
export const LEFT_PANEL_CATEGORY_TRANSLATION_KEYS: Partial<
  Record<LeftPanelView, string>
> = {
  documents: "documents",
  nodes: "nodes",
  favorites: "favoriteNodes",
  history: "recentNodes",
  settings: "workflowSettings",
  workflows: "workflows",
  apps: "apps",
  chats: "chats",
  sketches: "sketches",
  scripts: "scripts",
  storyboards: "storyboards",
  entities: "entities",
  examples: "examples",
  timelines: "timelines",
  jsscripts: "jsScripts",
  skills: "skills",
  assets: "assets",
  library: "library",
  more: "more",
  files: "files"
};

/** Left-panel views gated behind Workbench layout (Settings > General > Workbench layout). */
export const WORKBENCH_ONLY_LEFT_PANEL_VIEWS: readonly LeftPanelView[] = [
  "files",
  "skills"
];

export const isWorkbenchOnlyLeftPanelView = (
  view: string
): view is LeftPanelView =>
  (WORKBENCH_ONLY_LEFT_PANEL_VIEWS as readonly string[]).includes(view);

/** Group 1 on the left rail: workspace tab destinations (close any drawer). */
export const LEFT_PANEL_TAB_DESTINATIONS: readonly LeftPanelTopLevelCategory[] =
  [LEFT_PANEL_CATEGORY_BY_ID.documents, LEFT_PANEL_CATEGORY_BY_ID.entities];

/** Group 2 on the left rail: editor-feeding drawers. */
export const LEFT_PANEL_DRAWERS: readonly LeftPanelTopLevelCategory[] = [
  LEFT_PANEL_CATEGORY_BY_ID.chats,
  LEFT_PANEL_CATEGORY_BY_ID.library
];

export const LEFT_PANEL_DIRECT: readonly LeftPanelTopLevelCategory[] = [
  ...LEFT_PANEL_TAB_DESTINATIONS,
  ...LEFT_PANEL_DRAWERS
];

export const LEFT_PANEL_MORE_GROUPS: readonly LeftPanelSection[] = [
  {
    id: "project",
    label: "Project",
    categories: [{ ...LEFT_PANEL_CATEGORY_BY_ID.files, label: "Files" }]
  },
  {
    id: "agent-tools",
    label: "Agent tools",
    categories: [LEFT_PANEL_CATEGORY_BY_ID.skills]
  }
];

/**
 * Nodes shows only in the workflow and game editors, so it comes last: the
 * icons above it keep their place when it appears and disappears.
 */
export const LEFT_PANEL_TOP_LEVEL: readonly LeftPanelTopLevelCategory[] = [
  ...LEFT_PANEL_DIRECT,
  LEFT_PANEL_CATEGORY_BY_ID.more,
  LEFT_PANEL_CATEGORY_BY_ID.nodes
];

export const isRailTabDestination = (view: LeftPanelView | ""): boolean =>
  LEFT_PANEL_TAB_DESTINATIONS.some((category) => category.id === view);

export const isMorePanelView = (view: LeftPanelView | ""): boolean =>
  view === "more" ||
  LEFT_PANEL_MORE_GROUPS.some((group) =>
    group.categories.some((category) => category.id === view)
  );

const DOCUMENT_PANEL_VIEWS: ReadonlySet<LeftPanelView> = new Set([
  "documents",
  "workflows",
  "apps",
  "sketches",
  "scripts",
  "storyboards",
  "timelines",
  "jsscripts"
]);

export const isDocumentPanelView = (view: LeftPanelView | ""): boolean =>
  view !== "" && DOCUMENT_PANEL_VIEWS.has(view);

/**
 * Node sub-tabs shown inside the Nodes view. Each entry filters
 * MetadataStore down to one family of nodes.
 */
export const NODE_SUBCATEGORIES: readonly NodeSubcategory[] = [
  {
    id: "all",
    label: "All",
    icon: <AppsIcon />,
    filter: () => true
  },
  {
    id: "io",
    label: "I/O",
    icon: <LoginIcon />,
    filter: (m) =>
      m.node_type.startsWith("nodetool.input.") ||
      m.node_type.startsWith("nodetool.output.")
  },
  {
    id: "image",
    label: "Image",
    icon: <ImageIcon />,
    filter: (m) => isImageOutput(m) && !isAiNode(m)
  },
  {
    id: "image-ai",
    label: "Image AI",
    icon: <AutoAwesomeIcon />,
    filter: (m) => isImageOutput(m) && isAiNode(m)
  },
  {
    id: "video",
    label: "Video",
    icon: <MovieIcon />,
    filter: (m) => isVideoOutput(m) && !isAiNode(m)
  },
  {
    id: "video-ai",
    label: "Video AI",
    icon: <AutoAwesomeIcon />,
    filter: (m) => isVideoOutput(m) && isAiNode(m)
  },
  {
    id: "audio",
    label: "Audio",
    icon: <AudiotrackIcon />,
    filter: (m) => isAudioOutput(m) && !isAiNode(m)
  },
  {
    id: "audio-ai",
    label: "Audio AI",
    icon: <AutoAwesomeIcon />,
    filter: (m) => isAudioOutput(m) && isAiNode(m)
  },
  {
    id: "3d-models",
    label: "3D",
    icon: <ViewInArIcon />,
    filter: is3dOutput
  },
  {
    id: "agents",
    label: "Agents",
    icon: <SmartToyIcon />,
    filter: (m) => /(^|\.)agents\./.test(m.node_type)
  },
  {
    id: "control-flow",
    label: "Control",
    icon: <CallSplitIcon />,
    filter: (m) => m.node_type.startsWith("nodetool.control.")
  }
];

export const getTopLevelCategory = (
  id: LeftPanelView
): LeftPanelTopLevelCategory => LEFT_PANEL_CATEGORY_BY_ID[id];

export const getNodeSubcategory = (
  id: NodeCategoryId
): NodeSubcategory | undefined => NODE_SUBCATEGORIES.find((c) => c.id === id);

/**
 * Filter all metadata down to the entries that belong to this sub-category.
 * Ordering and query matching are handled by the smart node ranker
 * (`rankSearchNodes`), so this only resolves category membership.
 */
export const filterNodesForCategory = (
  category: NodeSubcategory,
  all: NodeMetadata[]
): NodeMetadata[] => all.filter(category.filter);
