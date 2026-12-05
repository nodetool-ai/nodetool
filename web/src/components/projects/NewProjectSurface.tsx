/**
 * "What do you want to make?" — the editor home surface.
 *
 * The prompt opens a normal chat in the current project. The
 * box takes the chat composer's triggers: `/` completes a skill and `@` picks
 * an asset or a library entity, so the opening turn is written the same way
 * every other turn is. A starter is one of the user's skills — their own or one
 * NodeTool ships — and the prompt is the one record of which was picked: a
 * pill writes `/<name>` into the prompt, `/` completes it, and a hand-typed one
 * counts the same, so the pills light up from the text and can never disagree
 * with what the agent is handed. Blank documents keep
 * their place at the foot of the view, opening loose tabs the way the `+ New`
 * menu always did.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement
} from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  DEFAULT_NATIVE_GAME_TEMPLATE,
  isModelSelected,
  type CreativeContext,
  type Entity
} from "@nodetool-ai/protocol";
import { createTopDownRoomGame, createNative3DGame } from "@nodetool-ai/game-runtime";
import AccountTreeOutlinedIcon from "@mui/icons-material/AccountTreeOutlined";
import AttachFileOutlinedIcon from "@mui/icons-material/AttachFileOutlined";
import ArrowUpwardIcon from "@mui/icons-material/ArrowUpward";
import AutoAwesomeOutlinedIcon from "@mui/icons-material/AutoAwesomeOutlined";
import ChatBubbleOutlineIcon from "@mui/icons-material/ChatBubbleOutline";
import CreateNewFolderOutlinedIcon from "@mui/icons-material/CreateNewFolderOutlined";
import DescriptionOutlinedIcon from "@mui/icons-material/DescriptionOutlined";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import ExploreOutlinedIcon from "@mui/icons-material/ExploreOutlined";
import HubOutlinedIcon from "@mui/icons-material/HubOutlined";
import ImageOutlinedIcon from "@mui/icons-material/ImageOutlined";
import InsertDriveFileOutlinedIcon from "@mui/icons-material/InsertDriveFileOutlined";
import MicNoneOutlinedIcon from "@mui/icons-material/MicNoneOutlined";
import PeopleAltOutlinedIcon from "@mui/icons-material/PeopleAltOutlined";
import PersonOutlineOutlinedIcon from "@mui/icons-material/PersonOutlineOutlined";
import RecordVoiceOverOutlinedIcon from "@mui/icons-material/RecordVoiceOverOutlined";
import SportsEsportsOutlinedIcon from "@mui/icons-material/SportsEsportsOutlined";
import VideocamOutlinedIcon from "@mui/icons-material/VideocamOutlined";
import ViewDayOutlinedIcon from "@mui/icons-material/ViewDayOutlined";
import ViewInArOutlinedIcon from "@mui/icons-material/ViewInArOutlined";
import WebOutlinedIcon from "@mui/icons-material/WebOutlined";

import {
  BORDER_RADIUS,
  AlertBanner,
  Box,
  Caption,
  Chip,
  CircularActionButton,
  CloseButton,
  Divider,
  EditorButton,
  EYEBROW,
  FlexColumn,
  FlexRow,
  GAP,
  Label,
  InspectorSelect,
  MenuItemPrimitive,
  ContextMenu,
  MOTION,
  reducedMotion,
  ResponsiveImage,
  ScrollArea,
  SHADOW,
  CONTROL,
  SPACING,
  SPACING_PX,
  Text,
  TextInput,
  Tooltip,
  TYPOGRAPHY
} from "../ui_primitives";
import type {
  Asset,
  LanguageModel,
  MessageContent,
  Workflow
} from "../../stores/ApiTypes";
import useModelPreferencesStore from "../../stores/ModelPreferencesStore";
import type { DroppedFile } from "../chat/types/chat.types";
import { useAssetStore } from "../../stores/AssetStore";
import {
  examplePackageName,
  exampleSeedRef
} from "../../utils/exampleWorkflow";
import type { BuildFromPlanResult } from "../../hooks/workflow/useBuildFromPlan";
import { useFileHandling } from "../chat/hooks/useFileHandling";
import { useComposerAssetUpload } from "../chat/hooks/useComposerAssetUpload";
import { isMac } from "../../utils/platform";
import { useTextareaAssetMention } from "../chat/composer/useTextareaAssetMention";
import { useTextareaSkillMention } from "../chat/composer/useTextareaSkillMention";
import { assetToUri } from "../node_types/editing/promptComposer/promptTokens";
import { assetIdFromLocator } from "../../utils/mediaRef";
import { useEntities } from "../../serverState/useEntities";
import EntityPickerDialog from "../entities/EntityPickerDialog";
import CommunityLinks from "../onboarding/CommunityLinks";
import { useNotificationStore } from "../../stores/NotificationStore";
import useGlobalChatStore from "../../stores/GlobalChatStore";
import { openSubscriptionOnboarding } from "../../stores/SubscriptionOnboardingStore";
import { isElectron, isLocalhost } from "../../lib/env";
import {
  PROJECT_NEW_REF,
  LOOSE_PROJECT_ID,
  creationProjectId,
  tabId,
  useWorkspaceTabsStore,
  type GuidedFlowTarget
} from "../../stores/WorkspaceTabsStore";
import {
  useCreateProject,
  useOpenProject,
  useProjectSummaries
} from "../../hooks/useProjects";
import { TYPE_COLOR, TYPE_GLYPH } from "../workspace/tabTypeIdentity";
import {
  TEXT_FILE_TEMPLATES,
  useNewDocumentCatalog,
  type NewDocumentSubmenu
} from "../workspace/newDocumentCatalog";
import {
  useCreateStoryboard,
  useExampleStoryboards
} from "../../hooks/storyboard/useStoryboards";
import { useLanguageProviderReadiness } from "../../hooks/useHasConfiguredProvider";
import {
  openProviderOnboarding,
  useProviderOnboardingStore
} from "../../stores/ProviderOnboardingStore";
import useOnboardingStore, {
  isOnboardingFinished
} from "../../stores/OnboardingStore";
import GettingStartedChecklist from "../onboarding/GettingStartedChecklist";
import FirstRunStarters from "../onboarding/FirstRunStarters";
import LocalAgentsCard from "../onboarding/LocalAgentsCard";
import CurrentProjectDocuments from "./CurrentProjectDocuments";
import RecentChats from "./RecentChats";
import RecentProjects from "./RecentProjects";
import ExploreExamples from "./ExploreExamples";
import StartCreationTypes, { type CreationTypeCard } from "./StartCreationTypes";
import StartStudios from "./StartStudios";
import LanguageModelMenuDialog from "../model_menu/LanguageModelMenuDialog";
import ReportBugButton from "../support/ReportBugButton";
import { openExamplesTab, openPageTab } from "../workspace/openPageTab";
import { ENTRY_CARDS, type EntryFlowId } from "../setup/entryCards";
import StoryboardSetupHost from "../setup/storyboard/StoryboardSetupHost";
import VideoSetupHost from "../setup/video/VideoSetupHost";
import ScriptSetupHost from "../setup/script/ScriptSetupHost";
import WorkflowSetupHost from "../setup/workflow/WorkflowSetupHost";
import GameSetupHost from "../setup/game/GameSetupHost";
import AppSetupHost, { type BuiltApp } from "../setup/app/AppSetupHost";
import type { GameStartAlternative } from "../setup/game/IdeaStep";
import type { BuildGameResult } from "../../hooks/game/useBuildGame";
import EntitySetupHost from "../setup/entity/EntitySetupHost";
import { newScriptSetupDocument } from "../setup/script/useScriptSetupFlow";
import { MAX_IMAGE_REFERENCES } from "../setup/image/setupContext";
import { useCreateScript } from "../../hooks/script/useScripts";
import { useWorkflowManager } from "../../contexts/WorkflowManagerContext";
import { trpcClient } from "../../trpc/client";
import {
  writeGameSetup,
  writeWorkflowSetup
} from "@nodetool-ai/protocol/api-schemas/workflows.js";
import { newDocumentId } from "../../lib/newDocumentId";
import { newStoryboardSetupDocument } from "../setup/storyboard/useStoryboardSetupFlow";
import { stageChatTurn } from "../chat/pendingChatTurn";
import {
  openCreateSession,
  referencesFromAttachments,
  type OpenCreateSessionOptions
} from "../create/openCreateSession";
import { PROJECT_COLOR } from "./projectIdentity";
import {
  composeFirstTurn,
  estimateFromHistory,
  formatEstimate,
  invokedStarter,
  invokesStarter,
  projectNameFromPrompt,
  promptWithEntities,
  promptWithoutStarter,
  rankStarters,
  starterLabel,
  toggleStarterInPrompt,
  VISIBLE_STARTERS
} from "./projectStarters";
import { useSkills } from "../../hooks/skills/useSkills";
import { useStartComfyWorkflow } from "../../hooks/useStartComfyWorkflow";
import { useComfyServerUrl } from "../../serverState/useComfyServerStatus";
/**
 * The kinds the start page leads with, in the order shown. Storyboard is one
 * of them because people who want a picture per scene took "Create video"
 * while it sat behind the fold (study-10-I1).
 */
const PRIMARY_CREATION_IDS: readonly EntryFlowId[] = [
  "image",
  "video",
  "storyboard",
  "app",
  "workflow"
];

/** The rest, behind "Explore all creation types". */
const MORE_CREATION_IDS: readonly EntryFlowId[] = [
  "script",
  "speech",
  "game",
  "entity"
];

/** The blank 3D model card's id; it opens a document, not a flow. */
const MODEL_CARD_ID = "model3d";

/**
 * The examples card's id; it opens the Examples page on its Workflows tab.
 * UX research study 13: people who wanted something ready-made opened
 * "Explore all creation types" first, and the examples were not there.
 */
const EXAMPLES_CARD_ID = "examples";

/**
 * The Comfy workflow card. It leads the row once the user has saved their own
 * ComfyUI, because nothing else led from a connected ComfyUI to a picture
 * (study-18-I3).
 */
const COMFY_CARD_ID = "comfy-workflow";

const CREATION_ICONS: Record<EntryFlowId | typeof MODEL_CARD_ID, React.ReactNode> = {
  image: <ImageOutlinedIcon />,
  video: <VideocamOutlinedIcon />,
  app: <WebOutlinedIcon />,
  workflow: <AccountTreeOutlinedIcon />,
  storyboard: <ViewDayOutlinedIcon />,
  script: <MicNoneOutlinedIcon />,
  speech: <RecordVoiceOverOutlinedIcon />,
  game: <SportsEsportsOutlinedIcon />,
  entity: <PersonOutlineOutlinedIcon />,
  [MODEL_CARD_ID]: <ViewInArOutlinedIcon />
};

/** Each kind's tint, from the theme so both modes answer for themselves. */
const CREATION_ACCENTS: Record<EntryFlowId | typeof MODEL_CARD_ID, string> = {
  image: "var(--palette-error-main)",
  video: "var(--palette-secondary-main)",
  app: "var(--palette-success-main)",
  workflow: "var(--palette-warning-main)",
  storyboard: "var(--palette-secondary-main)",
  script: "var(--palette-info-main)",
  speech: "var(--palette-info-main)",
  game: "var(--palette-warning-main)",
  entity: "var(--palette-primary-main)",
  [MODEL_CARD_ID]: "var(--palette-success-main)"
};

/** Width of the centered column, per the start page mockup. */
const COLUMN_WIDTH = 1200;
/** Width of the heading and the prompt box inside that column. */
const COMPOSER_WIDTH = 960;
/** Side of the round send button, in px. */
const SEND_BUTTON_SIZE = 40;
/** The measure of a centered line of intro copy, in px. */
const INTRO_TEXT_WIDTH = 640;
/** A dropped reference image's thumbnail, in px. */
const REFERENCE_THUMB_SIZE = 48;
/** The blank-document submenu's column, and the popover's room around it. */
const SUBMENU_WIDTH = 320;
const SUBMENU_MAX_WIDTH = 340;

/** A starter pill at rest: outlined, quiet, the project's colour on hover. */
/** A context control in the composer's toolbar: quiet until pointed at. */
const composerToolSx = {
  color: "text.secondary",
  borderRadius: BORDER_RADIUS.pill,
  "&:hover": { color: "text.primary", bgcolor: "action.hover" }
} as const;

interface SubmenuAnchor {
  kind: NewDocumentSubmenu;
  element: HTMLElement;
}

/**
 * The document an entry card created, which this tab then hosts.
 *
 * Discriminated because each flow lands somewhere different: a storyboard tab,
 * a timeline, a script, a workflow canvas — and the Game flow's own canvas,
 * which is a workflow too (D25). Image is absent on purpose — its flow renders
 * as an overlay on the sketch editor, so its card opens the editor straight
 * away rather than hosting a step here.
 * `ownsProject` says the card made the project row it files under. Set, and
 * "Change flow" deletes the row with the draft; unset, and the flow was
 * filed into the open project, which stays where it is.
 */
type SetupTarget = GuidedFlowTarget;

/** What the home prompt starts: a chat, or a Create tab of one kind. */
type HomeGoal = "chat" | "image" | "video" | "audio";

const HOME_GOALS: readonly { goal: HomeGoal; icon: ReactElement }[] = [
  { goal: "chat", icon: <ChatBubbleOutlineIcon /> },
  { goal: "image", icon: <ImageOutlinedIcon /> },
  { goal: "video", icon: <VideocamOutlinedIcon /> },
  { goal: "audio", icon: <RecordVoiceOverOutlinedIcon /> }
];

/** The card flow each Create goal runs. */
const HOME_GOAL_FLOWS: Record<Exclude<HomeGoal, "chat">, EntryFlowId> = {
  image: "image",
  video: "video",
  audio: "speech"
};

/** File kinds the Home composer offers a next step for. */
const isImageFile = (file: Pick<DroppedFile, "type">): boolean =>
  file.type.startsWith("image/");
const isVideoFile = (file: Pick<DroppedFile, "type">): boolean =>
  file.type.startsWith("video/");
const DOCUMENT_EXTENSIONS = /\.(docx?|pdf|txt|md|rtf|odt|fdx|fountain)$/i;
const isDocumentFile = (file: Pick<DroppedFile, "type" | "name">): boolean =>
  file.type.startsWith("text/") ||
  file.type === "application/pdf" ||
  file.type === "application/msword" ||
  file.type.includes("wordprocessingml") ||
  file.type === "application/rtf" ||
  DOCUMENT_EXTENSIONS.test(file.name);

/**
 * The Create mode a video start opens in: pictures animate, a clip with no
 * pictures is retaken, and nothing attached generates from the prompt.
 */
const videoSessionSeed = (
  attachments: readonly DroppedFile[]
): Pick<OpenCreateSessionOptions, "mode" | "references"> => {
  if (attachments.some(isImageFile)) {
    return {
      mode: "image_to_video",
      references: referencesFromAttachments(attachments)
    };
  }
  const clip = attachments.find(isVideoFile);
  if (clip) {
    return { mode: "retake", references: referencesFromAttachments([clip]) };
  }
  return { mode: "video", references: referencesFromAttachments(attachments) };
};

/** The notice asking for a model; dismissed once the model is picked. */
const PICK_MODEL_NOTICE_KEY = "new-project-pick-model";

const SETUP_TARGET_STORAGE_KEY = "nodetool-guided-setup-target";
const SETUP_TARGET_KINDS: ReadonlySet<string> = new Set([
  "entity",
  "storyboard",
  "video",
  "script",
  "workflow",
  "game",
  "app"
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Restore the document route the New Project tab was hosting before reload. */
const readSetupTarget = (): SetupTarget | null => {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const raw = window.sessionStorage.getItem(SETUP_TARGET_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const stored: unknown = JSON.parse(raw);
    if (!isRecord(stored) || stored["version"] !== 1) {
      return null;
    }
    const value = stored["target"];
    if (
      !isRecord(value) ||
      typeof value["kind"] !== "string" ||
      !SETUP_TARGET_KINDS.has(value["kind"]) ||
      typeof value["id"] !== "string" ||
      typeof value["projectId"] !== "string" ||
      typeof value["name"] !== "string" ||
      typeof value["ownsProject"] !== "boolean" ||
      (value["initialAssetId"] !== undefined &&
        typeof value["initialAssetId"] !== "string") ||
      (value["initialDescriptor"] !== undefined &&
        typeof value["initialDescriptor"] !== "string")
    ) {
      return null;
    }
    return {
      kind: value["kind"] as SetupTarget["kind"],
      id: value["id"],
      projectId: value["projectId"],
      name: value["name"],
      ownsProject: value["ownsProject"],
      ...(typeof value["initialAssetId"] === "string" && {
        initialAssetId: value["initialAssetId"]
      }),
      ...(typeof value["initialDescriptor"] === "string" && {
        initialDescriptor: value["initialDescriptor"]
      })
    };
  } catch {
    return null;
  }
};

const writeSetupTarget = (target: SetupTarget | null): void => {
  if (typeof window === "undefined") {
    return;
  }
  try {
    if (target) {
      window.sessionStorage.setItem(
        SETUP_TARGET_STORAGE_KEY,
        JSON.stringify({ version: 1, target })
      );
    } else {
      window.sessionStorage.removeItem(SETUP_TARGET_STORAGE_KEY);
    }
  } catch {
    // Storage may be unavailable. The current mounted flow remains usable.
  }
};

/** Which tab a finished flow opens. */
const SETUP_TAB_TYPE = {
  storyboard: "storyboard",
  video: "timeline",
  script: "script",
  workflow: "workflow",
  game: "game",
  app: "application"
} as const;

/** What a flow makes, in the creator's words. */
const setupKindTranslationKey: Record<SetupTarget["kind"], string> = {
  entity: "entity",
  storyboard: "storyboard",
  video: "video",
  script: "script",
  workflow: "workflow",
  game: "game",
  app: "app"
};

/**
 * One composer attachment, as a setup document may hold it.
 *
 * A durable locator only. Every setup document is PATCHed on each keystroke of
 * the brief, so a `data:` URI would push the file's bytes through autosave and
 * version history — the bytes go to the asset store first and the document
 * carries the `asset://` reference the store handed back.
 */
interface ComposerReference {
  uri: string;
  name: string;
  type: string;
}

/**
 * The composer's attachments as durable locators, uploading the ones that are
 * only bytes. A drag from the asset library already has its `asset://`
 * reference and is passed through untouched.
 */
const uploadComposerReferences = async (
  files: readonly DroppedFile[]
): Promise<ComposerReference[]> => {
  const createAsset = useAssetStore.getState().createAsset;
  const references: ComposerReference[] = [];
  for (const file of files) {
    if (file.assetUri) {
      references.push({ uri: file.assetUri, name: file.name, type: file.type });
      continue;
    }
    const blob = await (await fetch(file.dataUri)).blob();
    const asset = await createAsset(
      new File([blob], file.name, { type: file.type || blob.type })
    );
    references.push({
      uri: assetToUri(asset),
      name: file.name,
      type: file.type || blob.type
    });
  }
  return references;
};

/** Drop the draft document an entry card made. */
const deleteSetupDocument = async (target: SetupTarget): Promise<void> => {
  // Neither flow writes a document before it finishes.
  if (target.kind === "entity" || target.kind === "app") {
    return;
  }
  if (target.kind === "storyboard") {
    await trpcClient.storyboards.delete.mutate({ id: target.id });
    return;
  }
  if (target.kind === "script") {
    await trpcClient.scripts.delete.mutate({ id: target.id });
    return;
  }
  if (target.kind === "video") {
    await trpcClient.timeline.delete.mutate({ id: target.id });
    return;
  }
  // Workflow and Game both draft a workflow row.
  await trpcClient.workflows.delete.mutate({ id: target.id });
};

/**
 * What a graph build got wrong, one line each. Empty on a clean build.
 *
 * The flow's own surface is gone the moment this tab opens the canvas, so a
 * placement gap, a validation error or a refused run has to be said here or it
 * is never said at all. Both graph flows land here: the Workflow flow calls its
 * one run a test run, the Game flow just runs the graph, and the two results
 * differ only in that name.
 */
const buildFailures = (result: BuildFromPlanResult, t: TFunction): string[] => {
  const lines: string[] = [];
  if (result.issues.length > 0) {
    lines.push(
      t("pass3_32.projects.home.buildFailures.connections", { count: result.issues.length })
    );
  }
  if (result.validationErrors.length > 0) {
    lines.push(
      t("pass3_32.projects.home.buildFailures.validation", { errors: result.validationErrors.join("; ") })
    );
  }
  const run = result.testRun;
  if (run.error) {
    lines.push(t("pass3_32.projects.home.buildFailures.runRefused", { error: run.error }));
  }
  return lines;
};

/** What a game build could not draw, one line. Empty when every slot drew. */
const gameBuildFailures = (game: BuildGameResult, t: TFunction): string[] =>
  game.failures.length === 0
    ? []
    : [
        t("pass3_32.projects.home.buildFailures.gameArt", {
          count: game.failures.length,
          slots: game.failures.map((failure) => failure.slot).join(", "),
          reason: game.failures[0]?.reason ?? ""
        })
      ];

/**
 * Remove the workflow row that carried a finished Game flow. The game is the
 * document from here on, and the row would otherwise sit in the workflow list
 * as an empty "game" workflow. Best effort: the game is already open.
 */
const discardGameSetupWorkflow = async (workflowId: string): Promise<void> => {
  try {
    await trpcClient.workflows.delete.mutate({ id: workflowId });
  } catch {
    // The game opened; an orphaned setup row is harmless.
  }
};

interface NewProjectSurfaceProps {
  flowRef?: string;
  initialSetupTarget?: SetupTarget | null;
  /** False while this workspace tab is hidden behind another one. */
  active?: boolean;
}

const NewProjectSurface = ({
  flowRef,
  initialSetupTarget,
  active = true
}: NewProjectSurfaceProps) => {
  const { t } = useTranslation();
  const setupKindName = useCallback(
    (kind: SetupTarget["kind"]) =>
      t(`pass3_32.projects.home.flowNames.${setupKindTranslationKey[kind]}`),
    [t]
  );
  const [prompt, setPrompt] = useState("");
  const [showMoreFlows, setShowMoreFlows] = useState(false);
  const [gameDimension, setGameDimension] = useState<"2d" | "3d">("2d");
  // The starter row folds past `VISIBLE_STARTERS` until asked to show the rest.
  const [showAllStarters, setShowAllStarters] = useState(false);
  const [entityIds, setEntityIds] = useState<string[]>([]);
  const [entityPickerOpen, setEntityPickerOpen] = useState(false);
  const [submenu, setSubmenu] = useState<SubmenuAnchor | null>(null);
  const [starting, setStarting] = useState(false);
  // Off by default: new work files into the open project. The composer's
  // "New project" pill turns it on for the next send or card.
  const [startInNewProject, setStartInNewProject] = useState(false);
  const modelCreationInFlight = useRef(false);
  // The card that was clicked, while its documents are being made. Set, and
  // that card says so while the other cards are off (PRD § 6.1: one click
  // creates the row and the document, so a second one has nothing to add).
  const [pendingFlow, setPendingFlow] = useState<EntryFlowId | null>(null);
  // Each guided tab owns its target; the editor home keeps none.
  const [setupTarget, setSetupTarget] = useState<SetupTarget | null>(
    initialSetupTarget ?? null
  );
  // The model for the first chat turn. The prompt box has no model chip.
  const [modelAnchor, setModelAnchor] = useState<HTMLElement | null>(null);
  // A start requested before a provider was configured, resumed once one is.
  const [pendingStart, setPendingStart] = useState(false);
  // A start parked on the model menu, resumed once a model is picked.
  const [pendingModelStart, setPendingModelStart] = useState(false);
  // The flow can swap its own target and finish in the same tick — the example
  // route replaces the placeholder workflow with the copy, then finishes — so
  // the handlers read this rather than the render's copy of the state.
  const setupTargetRef = useRef<SetupTarget | null>(setupTarget);
  // Whether this guided tab is the one on screen. The New Project tab itself
  // (no `flowRef`) only finishes from a click, so it always is. The workflow
  // build opens the flow's own document to reach its canvas, and a creator
  // looking at that document is looking at the flow too.
  const guidedTabActive = useWorkspaceTabsStore(
    (state) =>
      !flowRef ||
      state.activeTabId === tabId("guided-flow", flowRef) ||
      (setupTarget !== null &&
        setupTarget.kind in SETUP_TAB_TYPE &&
        state.activeTabId ===
          tabId(
            SETUP_TAB_TYPE[setupTarget.kind as keyof typeof SETUP_TAB_TYPE],
            setupTarget.id
          ))
  );
  const guidedTabActiveRef = useRef(guidedTabActive);
  guidedTabActiveRef.current = guidedTabActive;
  // A finish that could not hand off yet: held while this tab is hidden, or
  // after its project failed to open.
  const [heldFinish, setHeldFinish] = useState<{
    result?: BuildFromPlanResult | null;
    game?: BuildGameResult;
    app?: BuiltApp;
  } | null>(null);
  const [finishError, setFinishError] = useState<string | null>(null);
  const refInputRef = useRef<HTMLInputElement>(null);
  const modelButtonRef = useRef<HTMLButtonElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  // Where the caret goes once a pill has rewritten the prompt: back in the
  // box, at the end, so the user keeps typing without a click.
  const pendingCaretRef = useRef<number | null>(null);

  const {
    droppedFiles,
    addDroppedFiles,
    removeFile,
    clearFiles,
    getFileContents
  } = useFileHandling();
  const { uploadFiles, isUploading } = useComposerAssetUpload(addDroppedFiles);
  const { data: entities } = useEntities();
  // Both the user's own skills and the ones NodeTool ships: either is a
  // starter, and either is invoked the same way.
  const { data: skills } = useSkills({ includeSystem: true });
  const summaries = useProjectSummaries();
  const createStoryboard = useCreateStoryboard();
  const createScript = useCreateScript();
  const createWorkflow = useWorkflowManager((state) => state.create);
  const openProject = useOpenProject();
  const createProject = useCreateProject();
  const closeTab = useWorkspaceTabsStore((state) => state.closeTab);
  const openTab = useWorkspaceTabsStore((state) => state.openTab);
  const hasHomeTab = useWorkspaceTabsStore((state) =>
    state.tabs.some((tab) => tab.id === tabId("project-new", PROJECT_NEW_REF))
  );
  const personalProjectId = useWorkspaceTabsStore(
    (state) => state.personalProjectId
  );
  const setActiveTab = useWorkspaceTabsStore((state) => state.setActiveTab);
  const setActiveProjectId = useWorkspaceTabsStore(
    (state) => state.setActiveProjectId
  );
  const setGuidedFlowTarget = useWorkspaceTabsStore(
    (state) => state.setGuidedFlowTarget
  );
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );
  const removeNotificationsByKey = useNotificationStore(
    (state) => state.removeNotificationsByKey
  );
  const providerReadiness = useLanguageProviderReadiness();
  const hasConfiguredProvider = providerReadiness.ready;
  const selectedModel = useGlobalChatStore((state) => state.selectedModel);
  // What the prompt starts: a chat, or a Create tab holding the prompt and the
  // attached pictures.
  const [goal, setGoal] = useState<HomeGoal>("chat");
  const createNewThread = useGlobalChatStore((state) => state.createNewThread);
  const setSelectedModel = useGlobalChatStore(
    (state) => state.setSelectedModel
  );
  // The checklist retires once the getting-started steps are done or
  // dismissed; veterans get the plain project surface.
  const showOnboarding = useOnboardingStore(
    (state) =>
      !isOnboardingFinished({
        completedSteps: state.completedSteps,
        dismissed: state.dismissed
      })
  );
  // Until the first result, the first-run starters take the checklist's
  // place: one guided task and three filled-in starters, each a click from
  // output.
  const firstResult = useOnboardingStore((state) => state.firstResult);
  const showFirstRun = showOnboarding && !firstResult;
  // Until the first result, Home shows only the first-run starters, the
  // prompt and the main creation cards. Skills, Studios, examples, recent
  // work and blank documents wait behind one "Show all ways to start".
  const [showAllWays, setShowAllWays] = useState(false);
  const simpleHome = showFirstRun && !showAllWays;
  // The first task fills the prompt, then starts it on the next render, once
  // `handleStart` reads the new prompt.
  const [pendingFirstTask, setPendingFirstTask] = useState<string | null>(null);

  // Blank documents opened from here are loose, as the strip promises — the
  // project being described does not exist yet.
  const {
    entries,
    createTextFile,
    createBlankStoryboard,
    installStoryboardExample,
    creating
  } = useNewDocumentCatalog({ projectId: LOOSE_PROJECT_ID }, () => {
    setSubmenu(null);
    useOnboardingStore.getState().markStep("keep-creating");
  });
  const { entries: projectEntries } = useNewDocumentCatalog({}, () => {
    useOnboardingStore.getState().markStep("keep-creating");
  });
  const modelEntry = projectEntries.find((entry) => entry.key === "model3d");
  const { data: exampleData, isLoading: examplesLoading } =
    useExampleStoryboards(submenu?.kind === "storyboards");

  const selectedEntities = useMemo(
    () => (entities ?? []).filter((entity) => entityIds.includes(entity.id)),
    [entities, entityIds]
  );

  const activeProjectId = useWorkspaceTabsStore(
    (state) => state.activeProjectId
  );

  /**
   * Make a document's project the one on screen before its tab opens. The
   * shell shows only the active project's tabs, so a tab filed into a project
   * that is not open stays hidden, and closing this tab then leaves the start
   * page. False when the project did not open; `openProject` says why.
   */
  const showDocumentProject = useCallback(
    async (projectId: string, fallbackName: string): Promise<boolean> => {
      if (projectId === LOOSE_PROJECT_ID || projectId === activeProjectId) {
        return true;
      }
      const match = (summaries.data ?? []).find(
        (summary) => summary.project.id === projectId
      );
      return openProject({
        id: projectId,
        name: match?.project.name ?? fallbackName
      });
    },
    [activeProjectId, openProject, summaries.data]
  );

  const starters = useMemo(
    () => rankStarters(skills ?? [], summaries.data ?? []),
    [skills, summaries.data]
  );

  // Read off the prompt, so a `/name` typed by hand lights its pill and a
  // deleted one goes dark. A skill the catalog no longer carries is no
  // starter at all, rather than a `/name` the agent would fail to resolve.
  const starter = useMemo(
    () => invokedStarter(prompt, starters),
    [prompt, starters]
  );

  // A guided flow takes the prompt as its idea, without the `/name` a starter
  // pill wrote: the flow has no use for it, and it would land in the idea
  // field and the tab name.
  const flowPrompt = useMemo(
    () => (starter ? promptWithoutStarter(prompt, starter.name) : prompt),
    [prompt, starter]
  );

  // The project the next piece of work goes into: the open one, or, with the
  // "New project" pill on, a project made now and named after the prompt.
  // Throws when the create fails, so the caller starts nothing.
  const resolveStartProject = useCallback(async (): Promise<{
    projectId: string;
    created: boolean;
  }> => {
    if (!startInNewProject) {
      return { projectId: creationProjectId(), created: false };
    }
    const project = await createProject.mutateAsync({
      name: projectNameFromPrompt(prompt, starter)
    });
    setStartInNewProject(false);
    return { projectId: project.id, created: true };
  }, [createProject, prompt, starter, startInNewProject]);

  // The folded row still shows the picked starter, wherever it ranks, so the
  // pill that is lit is never one that is hidden.
  const visibleStarters = useMemo(() => {
    if (showAllStarters || starters.length <= VISIBLE_STARTERS) {
      return starters;
    }
    const head = starters.slice(0, VISIBLE_STARTERS);
    return starter && !head.includes(starter) ? [...head, starter] : head;
  }, [showAllStarters, starter, starters]);
  const hiddenStarterCount = starters.length - visibleStarters.length;

  const handleToggleStarter = useCallback(
    (name: string) => {
      const next = toggleStarterInPrompt(
        prompt,
        starter?.name ?? null,
        starter?.name === name ? null : name
      );
      pendingCaretRef.current = next.length;
      setPrompt(next);
    },
    [prompt, starter]
  );

  useLayoutEffect(() => {
    const caret = pendingCaretRef.current;
    if (caret === null) {
      return;
    }
    pendingCaretRef.current = null;
    const element = promptRef.current;
    if (element) {
      element.focus();
      element.setSelectionRange(caret, caret);
    }
  }, [prompt]);

  const estimate = useMemo(
    () => estimateFromHistory(summaries.data ?? [], starter?.name ?? ""),
    [starter, summaries.data]
  );

  const addEntity = useCallback((entity: Entity) => {
    setEntityIds((ids) => (ids.includes(entity.id) ? ids : [...ids, entity.id]));
  }, []);

  const toggleEntity = useCallback((entity: Entity) => {
    setEntityIds((ids) =>
      ids.includes(entity.id)
        ? ids.filter((id) => id !== entity.id)
        : [...ids, entity.id]
    );
  }, []);

  // The prompt box carries the composer's own triggers: `@` picks an asset or
  // a library entity, `/` picks the skill to start from. A picked asset is
  // attached as an `asset://` reference the way a dropped file is. A picked
  // entity leaves its name in the text and joins the Entities pill, so the
  // box never shows a raw `entity://` token (UX research study 23) and every
  // route that carries the pill carries the entity.
  const handleSelectAsset = useCallback(
    (asset: Asset) => {
      addDroppedFiles([
        {
          id: "",
          dataUri: asset.thumb_url || asset.get_url || "",
          type: asset.content_type || "application/octet-stream",
          name: asset.name || asset.id,
          assetUri: assetToUri(asset)
        }
      ]);
    },
    [addDroppedFiles]
  );

  const { mentionMenu, handleKeyDown: handleMentionKeyDown } =
    useTextareaAssetMention({
      textareaRef: promptRef,
      value: prompt,
      setValue: setPrompt,
      onSelectAsset: handleSelectAsset,
      includeEntities: true,
      onSelectEntity: addEntity
    });

  // A skill picked from `/` is written into the prompt as `/name`, which is
  // all it takes to make it the starter: the pills and the project's kind
  // both read the prompt.
  const { skillMenu, handleKeyDown: handleSkillKeyDown } =
    useTextareaSkillMention({
      textareaRef: promptRef,
      value: prompt,
      setValue: setPrompt
    });

  // Any file attaches: a picture shows as a thumbnail and is a reference for
  // the image flows, any other file shows as a named chip, as a dropped one
  // does. Study 15 found people asking about a notes file here and the box
  // refusing it.
  const handleAttachFiles = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      uploadFiles(Array.from(event.target.files ?? []));
      // Clear the input so picking the same file twice still registers.
      event.target.value = "";
    },
    [uploadFiles]
  );

  const handleStart = useCallback(async () => {
    const text = prompt.trim();
    if (text.length === 0 || starting || isUploading) {
      return;
    }
    // The first chat turn needs a model; route key-less users
    // through provider onboarding first and resume the start once connected.
    if (providerReadiness.loading) {
      addNotification({
        type: "info",
        alert: true,
        content: t("pass3_32.projects.home.checkingModels")
      });
      return;
    }
    if (!hasConfiguredProvider) {
      setPendingStart(true);
      openProviderOnboarding({
        capability: "generate_message",
        reason: t("pass3_32.projects.home.chatNeedsModel")
      });
      return;
    }
    // A configured provider is not a picked model: the chat's model selection
    // starts on the "empty" sentinel, and a send with it never leaves the
    // client. Open this surface's own model menu rather than point at a
    // composer that is not on this screen, and start once a model is picked.
    // The Settings default language model counts: a connected account starts
    // the chat at once, and the model menu stays a way to change it.
    let sendModel = selectedModel;
    if (!isModelSelected(sendModel)) {
      const languageDefault =
        useModelPreferencesStore.getState().defaults["language_model"];
      if (languageDefault) {
        sendModel = {
          type: "language_model",
          provider: languageDefault.provider,
          id: languageDefault.id,
          name: languageDefault.name
        } as LanguageModel;
        setSelectedModel(sendModel);
      }
    }
    if (!isModelSelected(sendModel)) {
      setPendingModelStart(true);
      setModelAnchor(modelButtonRef.current);
      addNotification({
        type: "info",
        alert: true,
        content: t("pass3_32.projects.home.pickModelToStartChat"),
        dedupeKey: PICK_MODEL_NOTICE_KEY
      });
      return;
    }
    setStarting(true);
    try {
      const content: MessageContent[] = [
        {
          type: "text",
          text: composeFirstTurn({
            prompt: text,
            starter,
            entityIds: selectedEntities.map((entity) => entity.id)
          })
        },
        ...getFileContents()
      ];
      const { projectId, created } = await resolveStartProject();
      const threadId = await createNewThread(undefined, null, { projectId });
      stageChatTurn(threadId, content);
      // A chat started in a new project opens that project, or its tab
      // would be filed where it cannot be seen.
      if (
        created &&
        !(await showDocumentProject(projectId, projectNameFromPrompt(text, starter)))
      ) {
        return;
      }
      openTab({
        type: "chat",
        ref: threadId,
        mode: "view",
        title: t("pass3_32.projects.home.newChat"),
        projectId
      });
      useOnboardingStore.getState().markIdeaDescribed();
      closeTab(
        tabId(flowRef ? "guided-flow" : "project-new", flowRef ?? PROJECT_NEW_REF)
      );
    } catch (error) {
      addNotification({
        type: "error",
        alert: true,
        content: t("pass3_32.projects.home.openChatError", {
          error: error instanceof Error ? error.message : String(error)
        })
      });
    } finally {
      setStarting(false);
    }
  }, [
    addNotification,
    closeTab,
    createNewThread,
    flowRef,
    getFileContents,
    hasConfiguredProvider,
    isUploading,
    providerReadiness.loading,
    openTab,
    prompt,
    resolveStartProject,
    showDocumentProject,
    t,
    selectedEntities,
    selectedModel,
    setSelectedModel,
    starter,
    starting
  ]);

  // A new flow gets its own tab. Changes within that flow keep the same tab.
  // Every target records what the composer held, so "Change flow" can put it
  // back (O6). A swap within the flow keeps the record it already had: the
  // composer of a tab opened from Home is empty while the flow runs.
  const applySetupTarget = useCallback((next: SetupTarget | null) => {
    const target: SetupTarget | null =
      next && !next.carried
        ? {
            ...next,
            carried: setupTargetRef.current?.carried ?? {
              references: droppedFiles.flatMap((file) =>
                file.assetUri
                  ? [{ uri: file.assetUri, name: file.name, type: file.type }]
                  : []
              ),
              entityIds
            }
          }
        : next;
    if (flowRef) {
      setupTargetRef.current = target;
      setSetupTarget(target);
      setGuidedFlowTarget(flowRef, target);
    } else if (target) {
      if (!hasHomeTab) {
        openTab({
          type: "project-new",
          ref: PROJECT_NEW_REF,
          mode: "view",
          title: t("pass3_32.projects.home.homeTab")
        });
      }
      const ref = crypto.randomUUID();
      const id = openTab({
        type: "guided-flow",
        ref,
        mode: "edit",
        title: target.name,
        projectId: target.projectId,
        setupTarget: target
      });
      setActiveTab(id);
    }
  }, [
    droppedFiles,
    entityIds,
    flowRef,
    hasHomeTab,
    openTab,
    setActiveTab,
    setGuidedFlowTarget,
    t
  ]);

  // Carry an in-progress flow from the former single-tab session storage into
  // a normal guided tab once. The draft itself already lives in its document.
  useEffect(() => {
    if (flowRef) return;
    const legacyTarget = readSetupTarget();
    if (!legacyTarget) return;
    writeSetupTarget(null);
    applySetupTarget(legacyTarget);
  }, [flowRef, applySetupTarget]);

  /** One message for every card, so a failed create never dead-ends silently. */
  const reportEntryFailure = useCallback(
    (flow: string, error: unknown) => {
      addNotification({
        type: "error",
        alert: true,
        content: t("pass3_32.projects.home.startFlowError", {
          flow: t(`pass3_32.projects.home.flowNames.${flow}`, { defaultValue: flow }),
          error: error instanceof Error ? error.message : String(error)
        })
      });
    },
    [addNotification, t]
  );

  /**
   * Say what the composer holds that the chosen flow has no field for.
   *
   * PRD § 6.1 carries the typed prompt into step 1 and promises nothing else.
   * The flow targets hold different amounts of the rest, so the caller says
   * what its flow took. Naming what stays behind beats dropping it without a
   * word.
   */
  const noteUncarriedContext = useCallback(
    (
      flow: string,
      // `references` is a count when the flow takes only so many.
      carries: { entities: boolean; references: boolean | number }
    ) => {
      const left: string[] = [];
      const carried =
        carries.references === true
          ? droppedFiles.length
          : carries.references === false
            ? 0
            : carries.references;
      const leftOver = droppedFiles.length - carried;
      if (leftOver > 0) {
        left.push(t("pass3_32.projects.home.attachedFileCount", { count: leftOver }));
      }
      if (!carries.entities && selectedEntities.length > 0) {
        left.push(
          selectedEntities.length === 1
            ? t("pass3_32.projects.home.singleEntity", { name: selectedEntities[0].name })
            : t("pass3_32.projects.home.entityCount", { count: selectedEntities.length })
        );
      }
      if (left.length === 0) {
        return;
      }
      addNotification({
        type: "info",
        alert: true,
        content: t("pass3_32.projects.home.uncarriedContext", {
          flow: t(`pass3_32.projects.home.flowNames.${flow}`, { defaultValue: flow }),
          items: left.join(", ")
        })
      });
    },
    [addNotification, droppedFiles, selectedEntities, t]
  );

  // The Storyboard entry card (PRD § 6.1, D2). Explicit: nothing typed in the
  // prompt box reaches the flow unless this card is clicked — a plain prompt
  // and a `/skill` prompt both keep going to normal chat through
  // `handleStart`. The board is created with its stage already at `idea` and
  // the typed prompt as its brief, so the flow resumes from the document
  // alone (D3). The board is filed into the selected project.
  const startStoryboardFlow = useCallback(
    async (projectId: string) => {
      if (starting) {
        return;
      }
      const text = flowPrompt.trim();
      const name =
        text.length > 0 ? projectNameFromPrompt(text, null) : t("pass3_32.projects.home.documentNames.storyboard");
      setStarting(true);
      try {
        const board = await createStoryboard.mutateAsync({
          name,
          projectId,
          document: {
            ...newStoryboardSetupDocument(text),
            // The one setup document with a cast field, so the entities picked
            // in the composer come along.
            entityIds
          }
        });
        noteUncarriedContext("storyboard", {
          entities: true,
          references: false
        });
        applySetupTarget({
          kind: "storyboard",
          id: board.id,
          projectId,
          name,
          ownsProject: false
        });
      } catch (error) {
        reportEntryFailure("storyboard", error);
      } finally {
        setStarting(false);
      }
    },
    [
      applySetupTarget,
      createStoryboard,
      entityIds,
      noteUncarriedContext,
      flowPrompt,
      reportEntryFailure,
      starting,
      t
    ]
  );

  // The Video card. `timeline.create` takes no document, so the setup goes in
  // as one PATCH straight after — the flow reads it off the loaded sequence.
  const startVideoFlow = useCallback(
    async (projectId: string) => {
      if (starting) {
        return;
      }
      const text = flowPrompt.trim();
      const name =
        text.length > 0
          ? projectNameFromPrompt(text, null)
          : t("pass3_32.projects.home.documentNames.video");
      setStarting(true);
      try {
        const references = await uploadComposerReferences(droppedFiles);
        const attachments = references.map((ref, idx) => ({
          id: `home-vid-ref-${idx}-${Date.now()}`,
          dataUri: ref.uri,
          type: ref.type || "image/png",
          name: ref.name,
          assetUri: ref.uri
        }));
        noteUncarriedContext("video", { entities: true, references: true });
        if (!(await showDocumentProject(projectId, name))) {
          return;
        }
        if (!hasHomeTab) {
          openTab({
            type: "project-new",
            ref: PROJECT_NEW_REF,
            mode: "view",
            title: t("pass3_32.projects.home.homeTab")
          });
        }
        await openCreateSession(projectId, {
          title: name,
          prompt: promptWithEntities(text, entityIds),
          ...videoSessionSeed(attachments)
        });
        closeTab(
          tabId(
            flowRef ? "guided-flow" : "project-new",
            flowRef ?? PROJECT_NEW_REF
          )
        );
      } catch (error) {
        reportEntryFailure("video", error);
      } finally {
        setStarting(false);
      }
    },
    [
      closeTab,
      droppedFiles,
      entityIds,
      flowPrompt,
      flowRef,
      hasHomeTab,
      noteUncarriedContext,
      openTab,
      reportEntryFailure,
      showDocumentProject,
      starting,
      t
    ]
  );

  const startScriptFlow = useCallback(
    async (projectId: string) => {
      if (starting) {
        return;
      }
      const text = flowPrompt.trim();
      const name =
        text.length > 0 ? projectNameFromPrompt(text, null) : t("pass3_32.projects.home.documentNames.script");
      setStarting(true);
      try {
        const references = await uploadComposerReferences(droppedFiles);
        const script = await createScript.mutateAsync({
          name,
          projectId,
          document: newScriptSetupDocument(text, {
            attachments: references.map(({ uri, name: fileName, type }) => ({
              uri,
              name: fileName,
              contentType: type
            })),
            entityIds
          })
        });
        noteUncarriedContext("script", { entities: true, references: true });
        applySetupTarget({
          kind: "script",
          id: script.id,
          projectId,
          name,
          ownsProject: false
        });
      } catch (error) {
        reportEntryFailure("script", error);
      } finally {
        setStarting(false);
      }
    },
    [
      applySetupTarget,
      createScript,
      droppedFiles,
      entityIds,
      noteUncarriedContext,
      flowPrompt,
      reportEntryFailure,
      starting,
      t
    ]
  );

  const startImageProject = useCallback(
    async (projectId: string) => {
      if (starting) {
        return;
      }
      const text = flowPrompt.trim();
      const name =
        text.length > 0 ? projectNameFromPrompt(text, null) : t("pass3_32.projects.home.documentNames.image");
      setStarting(true);
      try {
        // Only a picture can guide a picture; another attached file is named
        // as left behind.
        const references = await uploadComposerReferences(
          droppedFiles.filter((file) => file.type.startsWith("image/"))
        );
        const attachments = references.map((ref, idx) => ({
          id: `home-img-ref-${idx}-${Date.now()}`,
          dataUri: ref.uri,
          type: ref.type || "image/png",
          name: ref.name,
          assetUri: ref.uri
        }));
        noteUncarriedContext("image", {
          entities: true,
          references: Math.min(references.length, MAX_IMAGE_REFERENCES)
        });
        if (!(await showDocumentProject(projectId, name))) {
          return;
        }
        if (!hasHomeTab) {
          openTab({
            type: "project-new",
            ref: PROJECT_NEW_REF,
            mode: "view",
            title: t("pass3_32.projects.home.homeTab")
          });
        }
        await openCreateSession(projectId, {
          title: name,
          prompt: promptWithEntities(text, entityIds),
          references: referencesFromAttachments(attachments),
          mode: attachments.length > 0 ? "image_edit" : "image"
        });
        closeTab(
          tabId(
            flowRef ? "guided-flow" : "project-new",
            flowRef ?? PROJECT_NEW_REF
          )
        );
      } catch (error) {
        reportEntryFailure("image", error);
      } finally {
        setStarting(false);
      }
    },
    [
      closeTab,
      droppedFiles,
      entityIds,
      flowRef,
      hasHomeTab,
      noteUncarriedContext,
      openTab,
      flowPrompt,
      reportEntryFailure,
      showDocumentProject,
      starting,
      t
    ]
  );

  const startWorkflowFlow = useCallback(
    async (projectId: string) => {
      if (starting) {
        return;
      }
      const text = flowPrompt.trim();
      const name =
        text.length > 0 ? projectNameFromPrompt(text, null) : t("pass3_32.projects.home.documentNames.workflow");
      setStarting(true);
      try {
        const created = await createWorkflow({
          name,
          description: "",
          tags: [],
          access: "private",
          project_id: projectId,
          settings: writeWorkflowSetup({}, { stage: "idea", brief: text })
        });
        noteUncarriedContext("workflow", {
          entities: false,
          references: false
        });
        applySetupTarget({
          kind: "workflow",
          id: created.id,
          projectId,
          name,
          ownsProject: false
        });
      } catch (error) {
        reportEntryFailure("workflow", error);
      } finally {
        setStarting(false);
      }
    },
    [
      applySetupTarget,
      createWorkflow,
      noteUncarriedContext,
      flowPrompt,
      reportEntryFailure,
      starting,
      t
    ]
  );

  // Nothing is created until the build is green, so the flow's target names
  // the project and carries the description.
  const startAppFlow = useCallback(
    async (projectId: string) => {
      const text = flowPrompt.trim();
      noteUncarriedContext("app", { entities: false, references: false });
      applySetupTarget({
        kind: "app",
        id: crypto.randomUUID(),
        projectId,
        name: text.length > 0 ? projectNameFromPrompt(text, null) : t("pass3_32.projects.home.documentNames.app"),
        ownsProject: false,
        initialDescriptor: text
      });
    },
    [applySetupTarget, flowPrompt, noteUncarriedContext, t]
  );

  const startGameFlow = useCallback(
    async (projectId: string) => {
      if (starting) {
        return;
      }
      const text = flowPrompt.trim();
      const name =
        text.length > 0 ? projectNameFromPrompt(text, null) : t("pass3_32.projects.home.documentNames.game");
      setStarting(true);
      try {
        // A 2D game is designed first: the flow's document is a workflow row
        // carrying `settings.game`, the record the headless game tools share.
        if (gameDimension === "2d") {
          const setup = await createWorkflow({
            name,
            description: "",
            tags: [],
            access: "private",
            project_id: projectId,
            settings: writeGameSetup(
              {},
              { stage: "idea", brief: text, template: DEFAULT_NATIVE_GAME_TEMPLATE }
            )
          });
          noteUncarriedContext("game", {
            entities: false,
            references: false
          });
          applySetupTarget({
            kind: "game",
            id: setup.id,
            projectId,
            name,
            ownsProject: false
          });
          return;
        }
        const created = await trpcClient.games.create.mutate({
          projectId,
          name,
          dimension: "3d",
          document: createNative3DGame(newDocumentId())
        });
        noteUncarriedContext("game", {
          entities: false,
          references: false
        });
        if (!(await showDocumentProject(projectId, name))) return;
        openTab({
          type: "game",
          ref: created.game.id,
          mode: "edit",
          title: name,
          projectId
        });
        useOnboardingStore.getState().markStep("start-guided-flow");
        if (flowRef) closeTab(tabId("guided-flow", flowRef));
      } catch (error) {
        reportEntryFailure("game", error);
      } finally {
        setStarting(false);
      }
    },
    [
      applySetupTarget,
      closeTab,
      createWorkflow,
      flowRef,
      gameDimension,
      noteUncarriedContext,
      openTab,
      flowPrompt,
      reportEntryFailure,
      showDocumentProject,
      starting,
      t
    ]
  );

  const startEntityFlow = useCallback(
    async (projectId: string) => {
      if (starting) {
        return;
      }
      const text = flowPrompt.trim();
      const name =
        text.length > 0 ? projectNameFromPrompt(text, null) : t("pass3_32.projects.home.documentNames.entity");
      setStarting(true);
      try {
        const references = await uploadComposerReferences(droppedFiles);
        const initialAssetId = assetIdFromLocator(
          references.find((reference) => reference.type.startsWith("image/"))
            ?.uri
        );
        noteUncarriedContext("entity", {
          entities: false,
          // The entity takes one reference image.
          references: initialAssetId !== undefined ? 1 : 0
        });
        const target: SetupTarget = {
          kind: "entity",
          id: projectId,
          projectId,
          name,
          ownsProject: false,
          initialDescriptor: text
        };
        if (initialAssetId) {
          target.initialAssetId = initialAssetId;
        }
        applySetupTarget(target);
      } catch (error) {
        reportEntryFailure("entity", error);
      } finally {
        setStarting(false);
      }
    },
    [
      applySetupTarget,
      droppedFiles,
      noteUncarriedContext,
      flowPrompt,
      reportEntryFailure,
      starting,
      t
    ]
  );

  const startSpeechFlow = useCallback(
    async (projectId: string) => {
      try {
        await openCreateSession(projectId, { mode: "audio", prompt: flowPrompt.trim() });
        noteUncarriedContext("chat", { entities: false, references: false });
        closeTab(
          tabId(flowRef ? "guided-flow" : "project-new", flowRef ?? PROJECT_NEW_REF)
        );
      } catch (error) {
        reportEntryFailure("chat", error);
      }
    },
    [closeTab, flowRef, flowPrompt, noteUncarriedContext, reportEntryFailure]
  );

  const runDestinationFlow = useCallback(
    (id: EntryFlowId) => {
      const starters: Record<
        EntryFlowId,
        (projectId: string) => Promise<void>
      > = {
        entity: startEntityFlow,
        storyboard: startStoryboardFlow,
        video: startVideoFlow,
        script: startScriptFlow,
        speech: startSpeechFlow,
        image: startImageProject,
        workflow: startWorkflowFlow,
        game: startGameFlow,
        app: startAppFlow
      };
      // Marked before the first await, so the card reads as busy on the click
      // rather than on the create's first render.
      setPendingFlow(id);
      void resolveStartProject()
        .then(
          ({ projectId }) => starters[id](projectId),
          // Only the project's create is caught here: each flow reports
          // its own failures.
          (error: unknown) => {
            addNotification({
              type: "error",
              alert: true,
              content: t("pass3_32.projects.home.newProjectError", {
                error: error instanceof Error ? error.message : String(error)
              })
            });
          }
        )
        .finally(() => setPendingFlow(null));
    },
    [
      addNotification,
      resolveStartProject,
      t,
      startAppFlow,
      startEntityFlow,
      startGameFlow,
      startImageProject,
      startScriptFlow,
      startSpeechFlow,
      startStoryboardFlow,
      startVideoFlow,
      startWorkflowFlow
    ]
  );

  const handleEntryCard = useCallback(
    (id: string) => {
      if (pendingFlow !== null || starting || isUploading) {
        return;
      }
      // Through the card list, so the id that reaches the starters is a known
      // flow and no cast is needed to say so.
      const card = ENTRY_CARDS.find((entry) => entry.id === id);
      if (!card) {
        return;
      }
      runDestinationFlow(card.id);
    },
    [isUploading, pendingFlow, runDestinationFlow, starting]
  );

  // Send starts a chat, or opens a Create tab the way the Image, Video and
  // Read aloud cards do.
  const sendLabel =
    goal === "chat"
      ? t("pass3_32.projects.home.sendToChat")
      : t("create_view.openInCreate");
  const handleSend = useCallback(() => {
    if (goal === "chat") {
      void handleStart();
      return;
    }
    if (pendingFlow !== null || starting || isUploading) {
      return;
    }
    runDestinationFlow(HOME_GOAL_FLOWS[goal]);
  }, [goal, handleStart, isUploading, pendingFlow, runDestinationFlow, starting]);

  // Attached files with an empty prompt: the chat send stays off until there
  // are words, so the composer names the next step for what was attached.
  const attachedKinds = useMemo(
    () => ({
      images: droppedFiles.some(isImageFile),
      video: droppedFiles.some(isVideoFile),
      documents: droppedFiles.some(isDocumentFile)
    }),
    [droppedFiles]
  );
  const showAttachedFileActions =
    goal === "chat" && prompt.trim().length === 0 && droppedFiles.length > 0;
  const handleAttachedFileAction = useCallback(
    (flow: "image" | "video" | "script") => {
      if (flow !== "script") {
        setGoal(flow);
      }
      if (pendingFlow !== null || starting || isUploading) {
        return;
      }
      runDestinationFlow(flow);
    },
    [isUploading, pendingFlow, runDestinationFlow, starting]
  );
  // Asking about the files needs words to send; write them in the box and
  // leave the send to the person.
  const handleAskAboutFiles = useCallback(() => {
    setPrompt(t("pass3_32.projects.home.attachedFileActions.askPrompt"));
    promptRef.current?.focus();
  }, [t]);

  const handleNewModel = async (): Promise<void> => {
    if (
      starting ||
      pendingFlow !== null ||
      isUploading ||
      creating !== null ||
      modelCreationInFlight.current ||
      !modelEntry?.create
    ) {
      return;
    }
    modelCreationInFlight.current = true;
    setStarting(true);
    try {
      await modelEntry.create();
    } finally {
      modelCreationInFlight.current = false;
      setStarting(false);
    }
  };

  const comfyServerUrl = useComfyServerUrl();
  const { start: startComfyWorkflow, starting: comfyStarting } =
    useStartComfyWorkflow();

  // The chosen card says what it is doing; the other cards are off, because a
  // second flow started over the first would create an unwanted draft.
  const creationCards = useMemo<{
    primary: readonly CreationTypeCard[];
    more: readonly CreationTypeCard[];
  }>(() => {
    const flowCard = (id: EntryFlowId, primary: boolean): CreationTypeCard => {
      const card: CreationTypeCard = {
        id,
        title: primary
          ? t(`pass3_32.projects.home.createCards.${id}.title`)
          : t(`pass3_32.projects.home.entryCards.${id}.title`),
        description: primary
          ? t(`pass3_32.projects.home.createCards.${id}.description`)
          : id === "game" && gameDimension === "3d"
            ? t("pass3_32.projects.home.entryCards.game.description3d")
            : t(`pass3_32.projects.home.entryCards.${id}.description`),
        icon: CREATION_ICONS[id],
        accent: CREATION_ACCENTS[id]
      };
      if (pendingFlow !== null) {
        return id === pendingFlow
          ? {
              ...card,
              meta: t("pass3_32.projects.home.disabled.creatingMeta"),
              disabled: true,
              // Every card files a draft into the open project and makes none.
              disabledReason: t("pass3_32.projects.home.disabled.creatingDraft")
            }
          : {
              ...card,
              disabled: true,
              disabledReason: t("pass3_32.projects.home.disabled.flowStarting")
            };
      }
      if (starting) {
        return {
          ...card,
          disabled: true,
          disabledReason: t("pass3_32.projects.home.disabled.documentOpening")
        };
      }
      // A card started now would take only the references already uploaded.
      return isUploading
        ? {
            ...card,
            disabled: true,
            disabledReason: t("pass3_32.projects.home.disabled.uploadingReferences")
          }
        : card;
    };
    const modelBusy =
      starting || pendingFlow !== null || isUploading || creating !== null;
    const modelCard: CreationTypeCard = {
      id: MODEL_CARD_ID,
      title: t("pass3_32.projects.home.createCards.model3d.title"),
      description: t("pass3_32.projects.home.createCards.model3d.description"),
      icon: CREATION_ICONS[MODEL_CARD_ID],
      accent: CREATION_ACCENTS[MODEL_CARD_ID],
      disabled: modelBusy,
      disabledReason: modelBusy
        ? t("pass3_32.projects.home.disabled.waitForCurrentWork")
        : undefined
    };
    const examplesCard: CreationTypeCard = {
      id: EXAMPLES_CARD_ID,
      title: t("pass3_32.projects.home.createCards.examples.title"),
      description: t("pass3_32.projects.home.createCards.examples.description"),
      icon: <ExploreOutlinedIcon />,
      accent: "var(--palette-primary-main)"
    };
    const comfyBusy = modelBusy || comfyStarting;
    const comfyCard: CreationTypeCard = {
      id: COMFY_CARD_ID,
      title: "Comfy workflow",
      description: comfyServerUrl
        ? "Your ComfyUI's models as a node graph"
        : "ComfyUI's own nodes, on Comfy Cloud or your own ComfyUI",
      icon: <HubOutlinedIcon />,
      accent: "var(--palette-info-main)",
      disabled: comfyBusy,
      disabledReason: comfyBusy
        ? t("pass3_32.projects.home.disabled.waitForCurrentWork")
        : undefined
    };
    const primary = PRIMARY_CREATION_IDS.map((id) => flowCard(id, true));
    return {
      primary: comfyServerUrl ? [...primary, comfyCard] : primary,
      more: [
        examplesCard,
        ...MORE_CREATION_IDS.map((id) => flowCard(id, false)),
        modelCard,
        ...(comfyServerUrl ? [] : [comfyCard])
      ]
    };
  }, [
    comfyServerUrl,
    comfyStarting,
    creating,
    gameDimension,
    isUploading,
    pendingFlow,
    starting,
    t
  ]);

  const handleCreationCard = (id: string): void => {
    if (id === COMFY_CARD_ID) {
      void startComfyWorkflow();
      return;
    }
    if (id === MODEL_CARD_ID) {
      void handleNewModel();
      return;
    }
    if (id === EXAMPLES_CARD_ID) {
      openExamplesTab("workflows");
      return;
    }
    handleEntryCard(id);
  };

  // A skill studio picks its starter, as the starter pill does, but never
  // lets one go: the tile always means "start from this".
  const handleStudioSkill = useCallback(
    (name: string) => {
      // Before the skill list loads, `starter` cannot see a `/name` already typed.
      if (invokesStarter(prompt, name)) {
        promptRef.current?.focus();
        return;
      }
      const next = toggleStarterInPrompt(prompt, starter?.name ?? null, name);
      pendingCaretRef.current = next.length;
      setPrompt(next);
    },
    [prompt, starter]
  );

  /**
   * The flow's last step wrote stage `done`: hand the finished board its own
   * tab and let this one go.
   *
   * The workflow flow is the one that returns a result — it builds, validates
   * and may test-run on its final action — and those failures are reported
   * here, because this tab is the last place that holds them.
   */
  const handleSetupFinished = useCallback(
    async (
      result?: BuildFromPlanResult | null,
      game?: BuildGameResult,
      app?: BuiltApp
    ) => {
      const target = setupTargetRef.current;
      if (!target || target.kind === "entity") {
        return;
      }
      // The App flow makes its app only when the build is green.
      if (target.kind === "app" && !app) {
        return;
      }
      // The Game flow's document is the workflow that carried the setup; the
      // tab it opens is the game the build made.
      if (target.kind === "game" && !game) {
        return;
      }
      // Every tab stays mounted, so a flow can finish (or load as finished)
      // while the creator works in another tab or project. Opening its
      // project then would pull them away, so the hand-off waits until this
      // tab is in view again.
      if (!guidedTabActiveRef.current) {
        setHeldFinish({ result, game, app });
        return;
      }
      if (!(await showDocumentProject(target.projectId, target.name))) {
        // The document is done, so the flow has no step left to show. The
        // hand-off is kept with a way to try it again.
        setHeldFinish({ result, game, app });
        setFinishError(
          t("pass3_32.projects.home.finishProjectOpenError", { kind: setupKindName(target.kind) })
        );
        return;
      }
      setFinishError(null);
      const failures = game
        ? gameBuildFailures(game, t)
        : result
          ? buildFailures(result, t)
          : [];
      if (failures.length > 0) {
        addNotification({
          type: "warning",
          alert: true,
          content: t("pass3_32.projects.home.openedWithBuildFailures", {
            kind: setupKindName(target.kind),
            failures: failures.join(" ")
          })
        });
      }
      openTab({
        type: SETUP_TAB_TYPE[target.kind],
        ref: game ? game.gameId : app ? app.appId : target.id,
        // A built app opens where it is used. In its editor the canvas showed
        // a static progress label and an empty alert, which study 8 read as a
        // run in progress and an error.
        mode: app ? "view" : "edit",
        title: game ? game.name : app ? app.name : target.name,
        projectId: target.projectId
      });
      if (game) {
        await discardGameSetupWorkflow(target.id);
      }
      if (failures.length === 0) {
        useOnboardingStore.getState().markStep("start-guided-flow");
      }
      applySetupTarget(null);
      if (flowRef) closeTab(tabId("guided-flow", flowRef));
    },
    [addNotification, applySetupTarget, closeTab, flowRef, openTab, showDocumentProject, setupKindName, t]
  );

  useEffect(() => {
    if (heldFinish && guidedTabActive && finishError === null) {
      setHeldFinish(null);
      void handleSetupFinished(
        heldFinish.result,
        heldFinish.game,
        heldFinish.app
      );
    }
  }, [finishError, guidedTabActive, handleSetupFinished, heldFinish]);

  const retryFinish = useCallback(() => {
    const held = heldFinish;
    setHeldFinish(null);
    setFinishError(null);
    void handleSetupFinished(held?.result, held?.game, held?.app);
  }, [handleSetupFinished, heldFinish]);

  const handleAppFinished = useCallback(
    (app: BuiltApp) => {
      void handleSetupFinished(null, undefined, app);
    },
    [handleSetupFinished]
  );

  const handleGameFinished = useCallback(
    (game: BuildGameResult) => {
      void handleSetupFinished(null, game);
    },
    [handleSetupFinished]
  );

  /**
   * A blank game from the Game flow's first step: the flow's workflow row is
   * dropped, and the game opens in the project the flow was filed under.
   */
  const startBlankGame = useCallback(
    async (kind: GameStartAlternative) => {
      const target = setupTargetRef.current;
      if (!target || target.kind !== "game") {
        return;
      }
      const dimension = kind === "blank-3d" ? "3d" : "2d";
      const created = await trpcClient.games.create.mutate({
        projectId: target.projectId,
        name: target.name,
        dimension,
        document:
          dimension === "3d"
            ? createNative3DGame(newDocumentId())
            : createTopDownRoomGame(newDocumentId())
      });
      await handleSetupFinished(null, {
        gameId: created.game.id,
        name: created.game.name || target.name,
        projectId: target.projectId,
        failures: [],
        skipped: []
      });
    },
    [handleSetupFinished]
  );

  const handleEntityFinished = useCallback(() => {
    useOnboardingStore.getState().markStep("start-guided-flow");
    applySetupTarget(null);
    openPageTab("entities");
    if (flowRef) closeTab(tabId("guided-flow", flowRef));
  }, [applySetupTarget, closeTab, flowRef]);

  /**
   * "Change flow" on step 1 — the shell asks first, this runs on confirm.
   *
   * Step 1 is cheap text (PRD § 6.2: nothing renders before step 3), so the
   * draft is worth nothing and is deleted rather than left behind. The project
   * row the card made goes with it — but only when the card made one: a flow
   * filed into the open project leaves that project where it is. The brief
   * the creator typed in step 1 comes back to the composer. A flow opened
   * from Home runs in its own tab, whose composer was empty, so the composer
   * is refilled from what the target recorded when the card was clicked (O6). Step 1 offers no way to
   * change references or entities, so that record is still what the flow holds.
   *
   * The host hands over the brief its own mounted document holds, before
   * anything is deleted. Reading it back from the server instead would race
   * the flows that persist on a debounce, and hand back the previous text (or
   * nothing) right after the deletion that made it unrecoverable. It is used
   * as given, empty included: a creator who cleared the field meant to.
   *
   * Errors are left to reject: the shell shows them on its own error line, and
   * the flow stays up rather than dropping the creator on a half-deleted draft.
   */
  const handleChangeFlow = useCallback(
    async (brief: string) => {
      const target = setupTargetRef.current;
      if (!target) {
        return;
      }
      await deleteSetupDocument(target);
      if (target.ownsProject) {
        await trpcClient.projects.delete.mutate({ id: target.projectId });
        if (flowRef) {
          openTab({
            type: "guided-flow",
            ref: flowRef,
            projectId: personalProjectId ?? LOOSE_PROJECT_ID
          });
          setActiveProjectId(personalProjectId);
        }
      }
      setPrompt(brief);
      const carried = target.carried;
      if (carried) {
        clearFiles();
        addDroppedFiles(
          carried.references.map((reference) => ({
            id: "",
            dataUri: reference.uri,
            type: reference.type,
            name: reference.name,
            assetUri: reference.uri
          }))
        );
        setEntityIds(carried.entityIds);
      }
      applySetupTarget(null);
    },
    [
      addDroppedFiles,
      applySetupTarget,
      clearFiles,
      flowRef,
      openTab,
      personalProjectId,
      setActiveProjectId
    ]
  );

  /**
   * "Start from an example" in the workflow flow (PRD § 11.1) — the browser is
   * inline in step 1, and this copies what was picked.
   *
   * The listed example carries an empty graph; the real one is materialized
   * server-side by `workflows.create` from its package and name, into a new
   * row. So the empty workflow the entry card made cannot be copied into and
   * is discarded here — nothing has been generated at step 1 (PRD § 6.2).
   *
   * The project row stays and takes the copy. The creator clicked an entry
   * card, which is a request for a project; the copy is what that project now
   * holds. The copy keeps the server-side project assignment and the tab group
   * association the entry card gave the placeholder.
   *
   * Returns the copy's id, which differs from the flow's own workflow: the
   * flow then writes no stage of its own and only finishes.
   */
  const startWorkflowFromExample = useCallback(
    async (example: Workflow): Promise<string | null> => {
      const placeholder = setupTargetRef.current;
      if (!placeholder || placeholder.kind !== "workflow") {
        return null;
      }
      const tags = example.tags ?? [];
      const copy = await createWorkflow(
        {
          name: example.name,
          description: example.description,
          package_name: example.package_name,
          tags: tags.includes("example") ? tags : [...tags, "example"],
          access: "private",
          project_id: placeholder.projectId
        },
        examplePackageName(example),
        exampleSeedRef(example)
      );
      // Pointed at the copy before the discard, so the finish that follows in
      // the same tick opens the example rather than the row about to go.
      applySetupTarget({
        kind: "workflow",
        id: copy.id,
        projectId: placeholder.projectId,
        name: copy.name || example.name,
        ownsProject: placeholder.ownsProject
      });
      // The copy is already this tab's target, so a failed discard must not
      // reject: the flow would stay up on a workflow with no setup and show
      // nothing. The copy opens, and the leftover row is named instead.
      try {
        await deleteSetupDocument(placeholder);
      } catch (error) {
        addNotification({
          type: "warning",
          alert: true,
          content: t("flowShell.notices.exampleCleanupFailed", {
            name: placeholder.name,
            detail: error instanceof Error ? error.message : String(error)
          })
        });
      }
      return copy.id;
    },
    [addNotification, applySetupTarget, createWorkflow, t]
  );

  /**
   * E2 § 8.1 "Start from a script": the brief goes to E3 and this tab becomes
   * the script flow, in the project the video card already made. The draft
   * sequence is discarded as Change flow discards it: it holds nothing yet,
   * and the script's `Send to timeline` makes a sequence of its own.
   */
  const startScriptFromVideo = useCallback(
    async (brief: string, creativeContext?: CreativeContext) => {
      const target = setupTargetRef.current;
      if (!target || starting) {
        return;
      }
      const text = brief.trim();
      const name =
        text.length > 0 ? projectNameFromPrompt(text, null) : target.name;
      setStarting(true);
      try {
        // The references and entities the video card took come along, as
        // they would had the Script card been picked from the composer.
        const script = await createScript.mutateAsync({
          name,
          projectId: target.projectId,
          document: newScriptSetupDocument(text, {
            attachments: (target.carried?.references ?? []).map(
              ({ uri, name: fileName, type }) => ({
                uri,
                name: fileName,
                contentType: type
              })
            ),
            entityIds: target.carried?.entityIds ?? [],
            creativeContext
          })
        });
        applySetupTarget({
          kind: "script",
          id: script.id,
          projectId: target.projectId,
          name,
          ownsProject: target.ownsProject
        });
        // The script is up either way; a draft that will not go only costs an
        // empty row, so it is not worth an error.
        await deleteSetupDocument(target).catch(() => undefined);
      } catch (error) {
        reportEntryFailure("script", error);
      } finally {
        setStarting(false);
      }
    },
    [applySetupTarget, createScript, reportEntryFailure, starting]
  );

  // A start that was parked on provider onboarding resumes on its own once a
  // provider is connected, so the user finishes the thing they asked for. The
  // dialog has done its job then: left open, it covered the model menu the
  // resumed start opens and then the chat that start opened.
  const resumeProject = useRef(handleStart);
  resumeProject.current = handleStart;
  useEffect(() => {
    if (!pendingStart || !hasConfiguredProvider) {
      return;
    }
    setPendingStart(false);
    useProviderOnboardingStore.getState().dismiss();
    void resumeProject.current();
  }, [pendingStart, hasConfiguredProvider]);

  const handleTryFirstTask = useCallback((text: string) => {
    setGoal("chat");
    setPrompt(text);
    setPendingFirstTask(text);
  }, []);
  useEffect(() => {
    if (pendingFirstTask === null || prompt !== pendingFirstTask) {
      return;
    }
    setPendingFirstTask(null);
    void resumeProject.current();
  }, [pendingFirstTask, prompt]);

  useEffect(() => {
    if (!pendingModelStart || !isModelSelected(selectedModel)) {
      return;
    }
    setPendingModelStart(false);
    removeNotificationsByKey(PICK_MODEL_NOTICE_KEY);
    void resumeProject.current();
  }, [pendingModelStart, selectedModel, removeNotificationsByKey]);

  // The handler rides the field wrapper, where MUI puts unknown props, and the
  // keydown reaches it by bubbling from the textarea. Both pickers only read
  // `key` and call `preventDefault`, so the retype is safe. Enter keeps its
  // newline — a project brief runs to more than one line — and Ctrl/⌘+Enter
  // starts, the way a multi-line composer submits everywhere else.
  const sendShortcutLabel = useMemo(
    () => (isMac() ? "⌘ Enter" : "Ctrl Enter"),
    []
  );

  const handlePromptKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const keyEvent =
        event as unknown as React.KeyboardEvent<HTMLTextAreaElement>;
      if (handleSkillKeyDown(keyEvent)) {
        return;
      }
      if (handleMentionKeyDown(keyEvent)) {
        return;
      }
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        handleSend();
      }
    },
    [handleMentionKeyDown, handleSkillKeyDown, handleSend]
  );

  // The app no longer opens the plan sign-ins on launch (UX study 17: 9 of 9
  // newcomers closed it unread). On a local install this pill is where they
  // are offered, since their sign-ins finish on this machine's loopback.
  const handleConnectProvider = useCallback(() => {
    if (isElectron || isLocalhost) {
      openSubscriptionOnboarding();
      return;
    }
    openProviderOnboarding();
  }, []);

  const handleOpenExamples = useCallback(() => {
    openPageTab("examples");
  }, []);

  // The checklist pill for guided flows: the cards live further down this
  // surface, so the pill scrolls to them instead of starting one itself.
  const handleStartGuidedFlow = useCallback(() => {
    document
      .getElementById("guided-flows")
      // Optional call: jsdom (and any non-visual host) has no scrolling.
      ?.scrollIntoView?.({ behavior: "smooth", block: "center" });
  }, []);

  // The checklist pill focuses the composer for the next chat turn.
  const handleDescribeIdea = useCallback(() => {
    const element = promptRef.current;
    element?.scrollIntoView?.({ behavior: "smooth", block: "center" });
    element?.focus();
  }, []);

  const handleOpenTutorials = useCallback(() => {
    openPageTab("tutorials");
  }, []);

  // The flow's last button unmounts with the flow, so focus would drop to the
  // page. It goes to the control that retries the hand-off, unless the creator
  // has already put it somewhere else.
  const retryFinishRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (finishError === null) {
      return;
    }
    const focused = document.activeElement;
    if (focused === null || focused === document.body) {
      retryFinishRef.current?.focus();
    }
  }, [finishError]);

  if (setupTarget && finishError) {
    return (
      <FlexColumn gap={SPACING.md} sx={{ p: SPACING.xl, maxWidth: COLUMN_WIDTH }}>
        <AlertBanner
          severity="error"
          title={t("pass3_32.projects.home.openFailureTitle")}
          action={
            <ReportBugButton
              label={t("pass3_32.projects.home.reportFailure")}
              variant="outlined"
              size="small"
              context={{
                source: "manual",
                summary: t("pass3_32.projects.home.guidedFlowOpenFailure", { kind: setupKindName(setupTarget.kind) }),
                errorText: finishError
              }}
            />
          }
        >
          {finishError}
        </AlertBanner>
        <EditorButton
          ref={retryFinishRef}
          variant="contained"
          onClick={retryFinish}
          sx={{ alignSelf: "flex-start" }}
        >
          {t("pass3_32.projects.home.openDocument", { kind: setupKindName(setupTarget.kind) })}
        </EditorButton>
      </FlexColumn>
    );
  }

  // An entry card was clicked: this tab is the flow now (PRD § 6.1).
  if (setupTarget) {
    if (setupTarget.kind === "entity") {
      if (setupTarget.initialAssetId) {
        return (
          <EntitySetupHost
            projectId={setupTarget.projectId}
            draftKey={flowRef}
            initialDescriptor={setupTarget.initialDescriptor ?? flowPrompt.trim()}
            initialAssetId={setupTarget.initialAssetId}
            onFinish={handleEntityFinished}
            onChangeFlow={handleChangeFlow}
          />
        );
      }
      return (
        <EntitySetupHost
          projectId={setupTarget.projectId}
          draftKey={flowRef}
          initialDescriptor={setupTarget.initialDescriptor ?? flowPrompt.trim()}
          onFinish={handleEntityFinished}
          onChangeFlow={handleChangeFlow}
        />
      );
    }
    if (setupTarget.kind === "video") {
      return (
        <VideoSetupHost
          sequenceId={setupTarget.id}
          active={active}
          onFinish={handleSetupFinished}
          onStartFromScript={(brief, creativeContext) =>
            void startScriptFromVideo(brief, creativeContext)
          }
          onChangeFlow={handleChangeFlow}
        />
      );
    }
    if (setupTarget.kind === "script") {
      return (
        <ScriptSetupHost
          scriptId={setupTarget.id}
          onFinish={handleSetupFinished}
          onChangeFlow={handleChangeFlow}
        />
      );
    }
    if (setupTarget.kind === "game") {
      return (
        <GameSetupHost
          workflowId={setupTarget.id}
          projectId={setupTarget.projectId}
          onStartAlternative={startBlankGame}
          onFinish={handleGameFinished}
          onChangeFlow={handleChangeFlow}
        />
      );
    }
    if (setupTarget.kind === "app") {
      return (
        <AppSetupHost
          projectId={setupTarget.projectId}
          draftKey={flowRef}
          initialBrief={setupTarget.initialDescriptor ?? flowPrompt.trim()}
          onFinish={handleAppFinished}
          onChangeFlow={handleChangeFlow}
        />
      );
    }
    if (setupTarget.kind === "workflow") {
      return (
        <WorkflowSetupHost
          workflowId={setupTarget.id}
          onStartFromExample={startWorkflowFromExample}
          onFinish={handleSetupFinished}
          onChangeFlow={handleChangeFlow}
        />
      );
    }
    return (
      <StoryboardSetupHost
        boardId={setupTarget.id}
        onFinish={handleSetupFinished}
        onChangeFlow={handleChangeFlow}
      />
    );
  }

  // One project's work: its documents, then its latest chats, both scoped by
  // the project picker in the documents header.
  const projectWork = (
    <FlexColumn sx={{ gap: { xs: SPACING.xl, sm: SPACING.xxl } }}>
      <CurrentProjectDocuments />
      <RecentChats />
    </FlexColumn>
  );

  const composerPillSx = {
    ...composerToolSx,
    border: "1px solid",
    borderColor: "divider",
    borderRadius: BORDER_RADIUS.pill,
    px: SPACING.lg
  };

  return (
    <ScrollArea fullHeight>
      <FlexColumn
        align="center"
        sx={(theme) => ({
          minHeight: "100%",
          px: { xs: SPACING.lg, sm: SPACING.xl },
          // A soft wash behind the heading, fading out before the cards.
          background: `radial-gradient(ellipse 70% 420px at 15% 0%, rgba(${theme.vars.palette.primary.mainChannel} / 0.08), transparent), radial-gradient(ellipse 60% 360px at 90% 0%, rgba(${theme.vars.palette.secondary.mainChannel} / 0.06), transparent)`
        })}
      >
        <FlexColumn
          sx={{
            width: "100%",
            maxWidth: `${COLUMN_WIDTH}px`,
            gap: { xs: SPACING.xxl, sm: SPACING.xxxl },
            pt: SPACING.xl
          }}
        >
          {/* The getting-started steps read as a thin bar above the page rather
              than a block wedged between the composer and the footer. */}
          {showFirstRun && (
            <FirstRunStarters
              onTryFirstTask={handleTryFirstTask}
              busy={starting || isUploading || pendingFlow !== null}
            />
          )}
          {showOnboarding && !showFirstRun && (
            <GettingStartedChecklist
              hasConfiguredProvider={hasConfiguredProvider}
              onConnectProvider={handleConnectProvider}
              onStartGuidedFlow={handleStartGuidedFlow}
              onDescribeIdea={handleDescribeIdea}
              onOpenExamples={handleOpenExamples}
            />
          )}
          {/* Offers to connect Claude Code, Codex or Antigravity when one is
              installed on this machine. Renders nothing otherwise. */}
          <LocalAgentsCard />

          <FlexColumn gap={SPACING.xl}>
            {/* The prompt's `/` and `@` menus open downward when
                the field is too near the top of the viewport for them to fit
                above it (`mentionMenuPosition`). */}
            <FlexColumn
              component="section"
              aria-label={t("pass3_32.projects.home.describeRegion")}
              gap={SPACING.xl}
              sx={{
                width: "100%",
                maxWidth: `${COMPOSER_WIDTH}px`,
                alignSelf: "center",
                pt: showOnboarding ? 0 : { xs: SPACING.xl, sm: SPACING.xxxl }
              }}
            >
              <FlexColumn gap={SPACING.sm} align="center">
                <Text size="giant" component="h1" sx={{ textAlign: "center" }}>
                  {t("pass3_32.projects.home.heading")}
                </Text>
                <Text
                  color="secondary"
                  // Balanced, so the second line is not one orphaned word.
                  sx={{
                    maxWidth: INTRO_TEXT_WIDTH,
                    textAlign: "center",
                    textWrap: "balance"
                  }}
                >
                  {t("pass3_32.projects.home.intro")}
                </Text>
              </FlexColumn>

              <FlexColumn
                sx={(theme) => ({
                  bgcolor: "background.paper",
                  border: "1px solid",
                  borderColor: "divider",
                  borderRadius: BORDER_RADIUS.xl,
                  boxShadow: SHADOW(theme).md,
                  transition: `${MOTION.border}, ${MOTION.shadow}`,
                  ...reducedMotion({ transition: MOTION.none }),
                  "&:hover": { borderColor: "action.active" },
                  "&:focus-within": { borderColor: "primary.main" }
                })}
              >
                <TextInput
                  value={prompt}
                  autoFocus
                  multiline
                  minRows={2}
                  maxRows={12}
                  variant="standard"
                  label={t("pass3_32.projects.home.chatPromptLabel")}
                  hideLabel
                  inputRef={promptRef}
                  placeholder={t("pass3_32.projects.home.promptPlaceholder")}
                  onChange={(event) => setPrompt(event.target.value)}
                  onKeyDown={handlePromptKeyDown}
                  slotProps={{ input: { disableUnderline: true } }}
                  sx={{ px: SPACING.xl, pt: SPACING.xl }}
                />
                {mentionMenu}
                {skillMenu}

                {droppedFiles.length > 0 && (
                  <FlexRow gap={SPACING.md} wrap sx={{ px: SPACING.xl }}>
                    {droppedFiles.map((file) =>
                      // A text file or a document has no picture to show, so
                      // it reads as its name rather than a broken thumbnail.
                      !file.type.startsWith("image/") ? (
                        <Chip
                          key={file.id}
                          icon={<InsertDriveFileOutlinedIcon />}
                          label={file.name}
                          onDelete={() => removeFile(file.id)}
                        />
                      ) : (
                      <Box key={file.id} sx={{ position: "relative" }}>
                        <ResponsiveImage
                          locator={file.dataUri}
                          alt={file.name}
                          fit="cover"
                          borderRadius={BORDER_RADIUS.sm}
                          showErrorFallback
                          sx={{ width: REFERENCE_THUMB_SIZE, height: REFERENCE_THUMB_SIZE }}
                        />
                        <CloseButton
                          onClick={() => removeFile(file.id)}
                          tooltip={t("pass3_32.projects.home.removeReference", { name: file.name })}
                          buttonSize="small"
                          iconVariant="clear"
                          sx={{
                            position: "absolute",
                            top: -SPACING_PX.xs,
                            right: -SPACING_PX.xs
                          }}
                        />
                      </Box>
                      )
                    )}
                  </FlexRow>
                )}

                {/* Files with no words leave the send off. Say why, and
                    offer what each kind of file most often starts. */}
                {showAttachedFileActions && (
                  <FlexRow
                    align="center"
                    gap={SPACING.sm}
                    wrap
                    role="group"
                    aria-label={t("pass3_32.projects.home.attachedFileActions.label")}
                    sx={{ px: SPACING.xl, pt: SPACING.md }}
                  >
                    <Caption color="muted" sx={{ flexBasis: { xs: "100%", sm: "auto" } }}>
                      {t("pass3_32.projects.home.attachedFileActions.hint")}
                    </Caption>
                    {attachedKinds.images && (
                      <Chip
                        compact
                        icon={<VideocamOutlinedIcon />}
                        label={t("pass3_32.projects.home.attachedFileActions.animate")}
                        onClick={() => handleAttachedFileAction("video")}
                      />
                    )}
                    {attachedKinds.images && (
                      <Chip
                        compact
                        icon={<ImageOutlinedIcon />}
                        label={t("pass3_32.projects.home.attachedFileActions.image")}
                        onClick={() => handleAttachedFileAction("image")}
                      />
                    )}
                    {!attachedKinds.images && attachedKinds.video && (
                      <Chip
                        compact
                        icon={<VideocamOutlinedIcon />}
                        label={t("pass3_32.projects.home.attachedFileActions.retake")}
                        onClick={() => handleAttachedFileAction("video")}
                      />
                    )}
                    {attachedKinds.documents && (
                      <Chip
                        compact
                        icon={<DescriptionOutlinedIcon />}
                        label={t("pass3_32.projects.home.attachedFileActions.script")}
                        onClick={() => handleAttachedFileAction("script")}
                      />
                    )}
                    <Chip
                      compact
                      icon={<ChatBubbleOutlineIcon />}
                      label={t("pass3_32.projects.home.attachedFileActions.ask")}
                      onClick={handleAskAboutFiles}
                    />
                  </FlexRow>
                )}

                {/* The context a turn carries sits quietly on the left as
                    pills; the one primary action is the round send on the
                    right. */}
                <FlexRow
                  align="center"
                  gap={SPACING.sm}
                  wrap
                  sx={{ px: SPACING.lg, pt: SPACING.md, pb: SPACING.lg }}
                >
                  <EditorButton
                    variant="text"
                    color="inherit"
                    density="normal"
                    startIcon={<AttachFileOutlinedIcon />}
                    onClick={() => refInputRef.current?.click()}
                    sx={composerPillSx}
                  >
                    {droppedFiles.length === 0
                      ? t("pass3_32.projects.home.attachFiles")
                      : t("pass3_32.projects.home.attachedFileCountShort", { count: droppedFiles.length })}
                  </EditorButton>
                  <input
                    ref={refInputRef}
                    type="file"
                    multiple
                    aria-label={t("pass3_32.projects.home.attachFiles")}
                    onChange={handleAttachFiles}
                    style={{ display: "none" }}
                  />
                  {/* Nobody could say what "Entities · none" was
                      (study-17-I4), so a first run without an entity does
                      not show it. The "@" menu still reaches entities. */}
                  {!(simpleHome && (entities ?? []).length === 0) && (
                    <Tooltip
                      title={t("pass3_32.projects.home.entitiesHint")}
                      placement="bottom"
                      describeChild
                    >
                      <EditorButton
                        variant="text"
                        color="inherit"
                        density="normal"
                        startIcon={<PeopleAltOutlinedIcon />}
                        onClick={() => setEntityPickerOpen(true)}
                        sx={composerPillSx}
                      >
                        {selectedEntities.length === 0
                          ? t("pass3_32.projects.home.entitiesNone")
                          : t("pass3_32.projects.home.entitiesSelected", {
                              entities: selectedEntities.map((entity) => entity.name).join(", ")
                            })}
                      </EditorButton>
                    </Tooltip>
                  )}
                  {goal === "chat" && (
                  <EditorButton
                    ref={modelButtonRef}
                    variant="text"
                    color="inherit"
                    density="normal"
                    startIcon={<AutoAwesomeOutlinedIcon />}
                    endIcon={<ExpandMoreIcon />}
                    onClick={(event) => setModelAnchor(event.currentTarget)}
                    sx={composerPillSx}
                  >
                    {isModelSelected(selectedModel)
                      ? t("pass3_32.projects.home.selectedModel", {
                          name: selectedModel?.name || selectedModel?.id
                        })
                      : t("pass3_32.projects.home.selectModel")}
                  </EditorButton>
                  )}
                  {/* Off: the work files into the open project. On: the next
                      send or card makes a project named after the prompt.
                      A first run has one project, so the toggle waits. */}
                  {!simpleHome && (
                  <Tooltip
                    title={t("pass3_32.projects.home.newProjectHint")}
                    placement="bottom"
                    describeChild
                  >
                    <EditorButton
                      variant="text"
                      color="inherit"
                      density="normal"
                      aria-pressed={startInNewProject}
                      startIcon={<CreateNewFolderOutlinedIcon />}
                      onClick={() => setStartInNewProject((on) => !on)}
                      sx={{
                        ...composerPillSx,
                        ...(startInNewProject && {
                          color: "primary.main",
                          borderColor: "primary.main",
                          bgcolor: "action.selected",
                          "&:hover": {
                            color: "primary.main",
                            bgcolor: "action.selected"
                          }
                        })
                      }}
                    >
                      {t("pass3_32.projects.home.newProject")}
                    </EditorButton>
                  </Tooltip>
                  )}
                  <Box sx={{ flex: 1 }} />
                  {estimate && (
                    <Box
                      component="span"
                      sx={{ ...TYPOGRAPHY.mono.caption, color: "text.secondary" }}
                    >
                      {formatEstimate(estimate)}
                    </Box>
                  )}
                  <Caption
                    color="muted"
                    aria-hidden
                    sx={{ display: { xs: "none", sm: "block" }, px: SPACING.sm }}
                  >
                    {sendShortcutLabel}
                  </Caption>
                  <CircularActionButton
                    icon={<ArrowUpwardIcon />}
                    ariaLabel={sendLabel}
                    tooltip={sendLabel}
                    tooltipPlacement="top"
                    size={SEND_BUTTON_SIZE}
                    color="primary.contrastText"
                    disabled={
                      // A Create tab can open empty; a chat needs a first message.
                      (goal === "chat" && prompt.trim().length === 0) ||
                      starting ||
                      isUploading ||
                      pendingFlow !== null
                    }
                    onClick={handleSend}
                    // The send keeps its colour while it waits for a prompt,
                    // faded rather than greyed out, as in the mockup.
                    sx={{
                      "&.Mui-disabled": {
                        opacity: 0.4,
                        bgcolor: "primary.main",
                        color: "primary.contrastText"
                      }
                    }}
                  />
                </FlexRow>
              </FlexColumn>

              <FlexRow
                justify="center"
                gap={SPACING.sm}
                wrap
                role="group"
                aria-label={t("pass3_32.projects.home.goals.label")}
              >
                {HOME_GOALS.map((item) => (
                  <Tooltip
                    key={item.goal}
                    title={t(`pass3_32.projects.home.goalHints.${item.goal}`)}
                    placement="bottom"
                    describeChild
                  >
                    <Chip
                      icon={item.icon}
                      label={t(`pass3_32.projects.home.goals.${item.goal}`)}
                      active={goal === item.goal}
                      onClick={() => setGoal(item.goal)}
                    />
                  </Tooltip>
                ))}
              </FlexRow>
              {/* A first run says what the picked kind does, in place of the
                  skill row, which waits behind "Show all ways to start". */}
              {simpleHome && (
                <Caption
                  color="secondary"
                  aria-live="polite"
                  sx={{ maxWidth: INTRO_TEXT_WIDTH, alignSelf: "center", textAlign: "center" }}
                >
                  {t(`pass3_32.projects.home.goalHints.${goal}`)}
                </Caption>
              )}
              {!simpleHome && starters.length > 0 && (
                <FlexColumn gap={SPACING.md} align="center">
                  <FlexRow
                    justify="center"
                    gap={SPACING.sm}
                    wrap
                    role="group"
                    aria-label={t("pass3_32.projects.home.startFromSkill")}
                  >
                    {visibleStarters.map((entry) => {
                      const active = entry.name === starter?.name;
                      return (
                        <Tooltip
                          key={entry.name}
                          title={entry.description}
                          placement="bottom"
                          // Described by, not named by: the pill's name stays
                          // the skill's label.
                          describeChild
                        >
                          <Chip
                            compact
                            label={starterLabel(entry.name)}
                            active={active}
                            // The picked starter is drawn in the project colour.
                            accent={active ? PROJECT_COLOR : undefined}
                            onClick={() => handleToggleStarter(entry.name)}
                          />
                        </Tooltip>
                      );
                    })}
                    {(hiddenStarterCount > 0 || showAllStarters) && (
                      <Chip
                        compact
                        aria-expanded={showAllStarters}
                        label={
                          showAllStarters
                            ? t("pass3_32.projects.home.showFewer")
                            : t("pass3_32.projects.home.moreStarters", { count: hiddenStarterCount })
                        }
                        onClick={() => setShowAllStarters((shown) => !shown)}
                        sx={{ borderStyle: "dashed" }}
                      />
                    )}
                  </FlexRow>
                  {starter ? (
                    <Caption
                      color="secondary"
                      sx={{ maxWidth: INTRO_TEXT_WIDTH, textAlign: "center" }}
                    >
                      {starter.description}
                    </Caption>
                  ) : (
                    <Caption color="muted">
                      {t("pass3_32.projects.home.pickSkillOrDescribe")}
                    </Caption>
                  )}
                </FlexColumn>
              )}
            </FlexColumn>

            <Box id="guided-flows">
              <StartCreationTypes
                primary={creationCards.primary}
                more={creationCards.more}
                expanded={showMoreFlows}
                onToggleExpanded={() => setShowMoreFlows((shown) => !shown)}
                onSelect={handleCreationCard}
                moreControls={
                  <FlexRow justify="flex-end" align="center" gap={GAP.compact}>
                    <Caption component="span" color="secondary">
                      {t("pass3_32.projects.home.gameDimension")}
                    </Caption>
                    <InspectorSelect
                      label={t("pass3_32.projects.home.gameDimension")}
                      value={gameDimension}
                      options={[
                        { value: "2d", label: t("pass3_32.projects.home.game2d") },
                        { value: "3d", label: t("pass3_32.projects.home.game3d") }
                      ]}
                      onChange={(value) => {
                        if (value === "2d" || value === "3d") {
                          setGameDimension(value);
                        }
                      }}
                    />
                  </FlexRow>
                }
              />
            </Box>
          </FlexColumn>

          {simpleHome ? (
            <FlexColumn align="center" gap={SPACING.sm}>
              <EditorButton
                variant="outlined"
                density="normal"
                aria-expanded={false}
                startIcon={<ExpandMoreIcon />}
                onClick={() => setShowAllWays(true)}
              >
                {t("pass3_32.projects.home.showAllWays")}
              </EditorButton>
              <Caption color="muted" sx={{ textAlign: "center" }}>
                {t("pass3_32.projects.home.showAllWaysHint")}
              </Caption>
            </FlexColumn>
          ) : (
            <>
              {/* Studios name an outcome and open an existing surface with
                  presets chosen. */}
              <StartStudios onSkill={handleStudioSkill} onFlow={handleCreationCard} />
              <RecentProjects />
              {/* Examples are a place to browse, so they sit after the ways to
                  make something and the way back into recent work. */}
              <ExploreExamples />
              {projectWork}
            </>
          )}
        </FlexColumn>

        <Box sx={{ flex: 1, minHeight: SPACING.xxxl }} />

        {/* One quiet footer: the blank documents and the two places to go when
            nothing above fits, rather than two rows competing for the same
            "where else can I start" question. */}
        <FlexColumn
          gap={SPACING.md}
          sx={{
            width: "100%",
            maxWidth: `${COLUMN_WIDTH}px`,
            pt: SPACING.xxl,
            pb: SPACING.xxl
          }}
        >
          <Divider />
          <FlexRow align="baseline" gap={SPACING.md} wrap>
            {simpleHome ? (
              <Caption color="secondary">
                {t("pass3_32.projects.home.needHelp")}
              </Caption>
            ) : (
              <>
                <Caption sx={{ ...EYEBROW, color: "text.secondary" }}>
                  {t("pass3_32.projects.home.blankDocument")}
                </Caption>
                <Caption color="muted">
                  {t("pass3_32.projects.home.blankDocumentDescription")}
                </Caption>
              </>
            )}
            <Box sx={{ flex: 1 }} />
            <EditorButton
              variant="text"
              density="compact"
              onClick={handleOpenExamples}
            >
              {t("pass3_32.projects.home.browseExamples")}
            </EditorButton>
            <EditorButton
              variant="text"
              density="compact"
              onClick={handleOpenTutorials}
            >
              {t("pass3_32.projects.home.tutorials")}
            </EditorButton>
          </FlexRow>
          {!simpleHome && (
          <Box
            sx={{
              display: "grid",
              gap: SPACING.sm,
              gridTemplateColumns: {
                xs: "repeat(2, minmax(0, 1fr))",
                sm: "repeat(3, minmax(0, 1fr))",
                md: "repeat(6, minmax(0, 1fr))"
              }
            }}
          >
            {entries.map((entry) => (
              <EditorButton
                key={entry.key}
                type="button"
                variant="text"
                disabled={creating !== null || starting || pendingFlow !== null}
                onClick={(event: React.MouseEvent<HTMLButtonElement>) => {
                  if (entry.submenu) {
                    setSubmenu({
                      kind: entry.submenu,
                      element: event.currentTarget
                    });
                    return;
                  }
                  void entry.create?.();
                }}
                sx={{
                  justifyContent: "flex-start",
                  width: "100%",
                  gap: (theme) => theme.spacing(SPACING.md),
                  height: CONTROL.height.md,
                  px: SPACING.md,
                  borderRadius: BORDER_RADIUS.md,
                  color: "text.primary",
                  "&:hover": { bgcolor: "action.hover" }
                }}
              >
                <Box
                  component="span"
                  aria-hidden
                  sx={{ color: TYPE_COLOR[entry.type] }}
                >
                  {TYPE_GLYPH[entry.type]}
                </Box>
                <Label>
                {entry.submenu
                  ? `${t(`pass3_32.projects.home.blankEntries.${entry.key}`, { defaultValue: entry.label })} ▸`
                  : t(`pass3_32.projects.home.blankEntries.${entry.key}`, { defaultValue: entry.label })}
                </Label>
              </EditorButton>
            ))}
          </Box>
          )}
          <CommunityLinks />
        </FlexColumn>
      </FlexColumn>

      <EntityPickerDialog
        open={entityPickerOpen}
        onClose={() => setEntityPickerOpen(false)}
        onSelect={toggleEntity}
        title={t("pass3_32.projects.home.entitiesDialogTitle")}
        multiple
        selectedIds={entityIds}
        entities={entities}
      />

      <LanguageModelMenuDialog
        open={modelAnchor !== null}
        anchorEl={modelAnchor}
        onClose={() => {
          setModelAnchor(null);
          setPendingModelStart(false);
        }}
        onModelChange={(model) => {
          setSelectedModel(model);
          setModelAnchor(null);
        }}
        selectedModel={
          isModelSelected(selectedModel) ? selectedModel : undefined
        }
        requireToolSupport
      />

      <ContextMenu
        open={submenu !== null}
        anchorEl={submenu?.element ?? null}
        onClose={() => setSubmenu(null)}
        anchorOrigin={{ vertical: "top", horizontal: "left" }}
        transformOrigin={{ vertical: "bottom", horizontal: "left" }}
        maxHeight="50vh"
        paperSx={{ width: SUBMENU_WIDTH, maxWidth: SUBMENU_MAX_WIDTH }}
      >
        {submenu?.kind === "texts" &&
          TEXT_FILE_TEMPLATES.map((template) => (
            <MenuItemPrimitive
              key={template.filename}
              label={t(`pass3_32.projects.home.textTemplates.${template.filename.slice(template.filename.lastIndexOf(".") + 1)}`)}
              disabled={creating !== null}
              onClick={() => {
                void createTextFile(template);
              }}
            />
          ))}
        {submenu?.kind === "storyboards" && (
          <MenuItemPrimitive
            label={t("pass3_32.projects.home.blankStoryboard")}
            dividerAfter
            disabled={creating !== null}
            onClick={() => {
              void createBlankStoryboard();
            }}
          />
        )}
        {submenu?.kind === "storyboards" &&
          !examplesLoading &&
          (exampleData ?? []).map((example) => (
            <MenuItemPrimitive
              key={example.slug}
              label={example.name}
              secondary={t("pass3_32.projects.home.renderedExampleShots", { count: example.shotCount })}
              disabled={creating !== null}
              onClick={() => {
                void installStoryboardExample(example.slug, example.name);
              }}
            />
          ))}
      </ContextMenu>
    </ScrollArea>
  );
};

export default NewProjectSurface;
