/** @jsxImportSource @emotion/react */
/**
 * PromptBar — the one shared prompt box used by Home, Create, Chat and every
 * editor assistant.
 *
 * Gives every surface the same model chip, price line, reference attachments,
 * Image/Video/Audio (and Chat) switch, `@` mentions, paste/drop uploads, voice
 * dictation, prompt history, and Enter-to-send / Shift+Enter-newline behavior.
 */
import React, {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import AddIcon from "@mui/icons-material/AddOutlined";
import AppsIcon from "@mui/icons-material/Apps";
import ArrowUpwardIcon from "@mui/icons-material/ArrowUpward";
import AttachFileOutlinedIcon from "@mui/icons-material/AttachFileOutlined";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import { isModelSelected, type Entity } from "@nodetool-ai/protocol";

import {
  BORDER_RADIUS,
  Caption,
  CONTROL,
  ContextMenu,
  EditorButton,
  FlexColumn,
  FlexRow,
  FONT_WEIGHT,
  ListSubheader,
  LoadingSpinner,
  MenuItemPrimitive,
  SPACING,
  StatusDot,
  Text,
  Tooltip,
  TYPOGRAPHY
} from "../../ui_primitives";
import useGlobalChatStore from "../../../stores/GlobalChatStore";
import useMediaGenerationStore from "../../../stores/MediaGenerationStore";
import type { MediaGenerationRequest } from "../../../stores/MediaGenerationStore";
import {
  CREATE_BATCH_OPTIONS,
  createKindOf,
  inferCreateMode,
  referenceKind,
  type CreateKind,
  type CreateMode,
  type CreateReference,
  type InferCreateModeOptions
} from "../../../stores/CreateViewStore";
import { useChatDraftStore } from "../../../stores/ChatDraftStore";
import type {
  Asset,
  LanguageModel,
  MessageContent,
  PermissionMode
} from "../../../stores/ApiTypes";
import { useProviderModelLookup } from "../../../hooks/useModelsByProvider";
import { useAutoFocusEnabled } from "../../../hooks/useAutoFocusEnabled";
import { useFirstRunLanguageModel } from "../../../hooks/useFirstRunLanguageModel";
import { useMessageQueue } from "../../../hooks/useMessageQueue";
import { useCreateModelDefaults } from "../../create/useCreateModelDefaults";
import {
  CREATE_INPUT_NEEDS,
  createBlocker,
  createModelFor,
  type CreateBlocker
} from "../../create/createRequest";
import CreateReferences from "../../create/CreateReferences";
import {
  joinPromptEntities,
  splitPromptEntities
} from "../../create/createPromptEntities";
import { entityToUri } from "../../node_types/editing/promptComposer/promptTokens";
import type { ChatCommand, DroppedFile } from "../types/chat.types";
import { useDragAndDrop } from "../hooks/useDragAndDrop";
import { useComposerAssetUpload } from "../hooks/useComposerAssetUpload";
import { usePromptHistory } from "../hooks/usePromptHistory";
import {
  ComposerAttachDialog,
  type AttachedDocument
} from "./ComposerAttachDialog";
import { FilePreview } from "./FilePreview";
import { insertPromptReference } from "./insertPromptReference";
import { createMediaComposerStyles } from "./MediaChatComposer.styles";
import MediaControlChip from "./MediaControlChip";
import MediaCostEstimate from "./MediaCostEstimate";
import { buildMediaGenerationRequest } from "./mediaGenerationRequest";
import type { MediaOption } from "./MediaOptionMenu";
import { MentionedEntities } from "./MentionedEntities";
import ModeChips from "./ModeChips";
import ModelChip, { type ModelPickerHandle } from "./ModelChip";
import ModeProviderSetupBanner from "./ModeProviderSetupBanner";
import { videoModelPatch } from "./modelSelection";
import OptionChip from "./OptionChip";
import PermissionSelector from "./PermissionSelector";
import {
  attachmentFromAsset,
  attachmentFromDroppedFile,
  attachmentToCreateReference,
  attachmentToDroppedFile,
  attachmentToMessageContent,
  dedupeAttachments,
  modelTasks,
  type PromptAttachment
} from "./promptAttachment";
import PromptExtensionBanner, {
  usePromptExtensionAlerts
} from "./PromptExtensionBanner";
import PromptModeSwitch, {
  promptKindIcon,
  promptKindOf,
  type PromptKind,
  type PromptMode
} from "./PromptModeSwitch";
import ReasoningSelector from "./ReasoningSelector";
import SelectModelBanner from "./SelectModelBanner";
import { StopGenerationButton } from "./StopGenerationButton";
import { useModeProviderSetup } from "./useModeProviderSetup";
import { useTextareaAssetMention } from "./useTextareaAssetMention";
import { useTextareaSkillMention } from "./useTextareaSkillMention";
import { useVoiceInput } from "./voice/useVoiceInput";
import { VoiceInputControl } from "./voice/VoiceInputControl";
import { VoiceRecordingBar } from "./voice/VoiceRecordingBar";

export type { PromptAttachment } from "./promptAttachment";
export type { PromptKind, PromptMode } from "./PromptModeSwitch";

/** Textarea growth caps. On a phone the keyboard already owns most of the screen. */
const TEXTAREA_MAX_HEIGHT = 220;
const MOBILE_TEXTAREA_MAX_HEIGHT = 140;

/** Below this card width chips shift into compact layout for narrow docks and phones. */
const NARROW_CARD_WIDTH = 520;
/** Only drop the permission-mode chip label at extreme micro-widths. */
const PERMISSION_COMPACT_CARD_WIDTH = 260;
/** From here up to this width the chip row shrinks its chips instead of wrapping. */
const SHRINK_CARD_WIDTH = 900;
/** Below this width a wrapped row serves better than shrunken chips. */
const WRAP_CARD_WIDTH = 720;

const NO_COMMANDS: readonly ChatCommand[] = [];
const PERMISSION_MODES: readonly PermissionMode[] = ["plan", "default", "auto"];

interface PermissionModeOption {
  readonly id: PermissionMode;
  readonly labelKey: string;
  readonly descriptionKey: string;
  readonly tone: "info" | "warning" | "success";
}

const PERMISSION_MODE_OPTIONS: readonly PermissionModeOption[] = [
  {
    id: "plan",
    labelKey: "plan",
    descriptionKey: "planDescription",
    tone: "info"
  },
  {
    id: "default",
    labelKey: "default",
    descriptionKey: "defaultDescription",
    tone: "warning"
  },
  {
    id: "auto",
    labelKey: "auto",
    descriptionKey: "autoDescription",
    tone: "success"
  }
];

const DEFAULT_KIND_MODES: Record<CreateKind, CreateMode> = {
  image: "image",
  video: "video",
  audio: "audio"
};

/** Split `/name argument` into its parts, or null for an ordinary prompt. */
const parseCommand = (
  text: string
): { name: string; argument: string } | null => {
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  return match
    ? { name: match[1].toLowerCase(), argument: (match[2] ?? "").trim() }
    : null;
};

/** Appends a dictated transcript to an existing prompt with a clean space separator. */
const appendVoiceTranscript = (current: string, transcript: string): string => {
  const trimmedCurrent = current.trimEnd();
  if (trimmedCurrent.length === 0) {
    return transcript;
  }
  return `${trimmedCurrent} ${transcript}`;
};

/** Mounts first-run language model seeding only on surfaces that support Chat. */
const ChatFirstRunSeeder = memo(() => {
  useFirstRunLanguageModel();
  return null;
});
ChatFirstRunSeeder.displayName = "ChatFirstRunSeeder";

/** Mounts media model default seeding only while a media mode is active. */
const MediaDefaultsSeeder = memo(({ mode }: { mode: CreateMode }) => {
  useCreateModelDefaults(mode);
  return null;
});
MediaDefaultsSeeder.displayName = "MediaDefaultsSeeder";

interface SkillBridgeHandle {
  handleKeyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>) => boolean;
}

interface ChatSkillMentionBridgeProps {
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  value: string;
  setValue: (next: string) => void;
  commands: readonly ChatCommand[];
  handlerRef: React.MutableRefObject<SkillBridgeHandle>;
  onStateChange: (state: { isOpen: boolean; menuId: string }) => void;
}

/** Keeps the `/skill` query mounted only in Chat mode so Create/Home stay lean. */
const ChatSkillMentionBridge = memo(
  ({
    textareaRef,
    value,
    setValue,
    commands,
    handlerRef,
    onStateChange
  }: ChatSkillMentionBridgeProps) => {
    const { skillMenu, handleKeyDown, isOpen, menuId } =
      useTextareaSkillMention({
        textareaRef,
        value,
        setValue,
        commands
      });
    handlerRef.current = { handleKeyDown };
    useEffect(() => {
      onStateChange({ isOpen, menuId });
    }, [isOpen, menuId, onStateChange]);
    return <>{skillMenu}</>;
  }
);
ChatSkillMentionBridge.displayName = "ChatSkillMentionBridge";

export interface PromptSubmitPayload {
  mode: PromptMode;
  /** Full prompt text including any `entity://` tokens. */
  prompt: string;
  /** Content blocks (text + attached media/files) for chat and media turns. */
  content: MessageContent[];
  /** Asset-backed references in CreateReference shape. */
  references: CreateReference[];
  /** Built media generation request when `mode !== "chat"`. */
  mediaGeneration?: MediaGenerationRequest;
  /** True when in `image` mode and the selected model supports `image_to_image`. */
  supportsImageReferences: boolean;
  /** Takes/batch count (1 when batch is omitted). */
  batch: number;
}

export interface PromptBarProps {
  /** Allow switching to Chat mode alongside Image / Video / Audio. */
  allowChat?: boolean;
  /** Controlled active mode (Create / Home). */
  mode?: PromptMode;
  /** Initial mode when uncontrolled (defaults to "chat" if allowChat else "image"). */
  defaultMode?: PromptMode;
  onModeChange?: (mode: PromptMode) => void;
  onKindChange?: (kind: PromptKind, options?: InferCreateModeOptions) => void;
  /** Hide the mode switcher (e.g. Studio beginner assistant). */
  hideModeSwitch?: boolean;

  /** Controlled prompt string (may contain `entity://` tokens). */
  value?: string;
  onValueChange?: (next: string) => void;
  /** External ref forwarded to the prompt textarea. */
  textareaRef?: React.Ref<HTMLTextAreaElement>;
  /** Override textarea placeholder. */
  placeholder?: string;
  /** Override textarea accessible label. */
  ariaLabel?: string;
  /** Focus textarea on mount (defaults to true). */
  autoFocus?: boolean;

  /** Controlled attachment list (Create / Home references). */
  attachments?: readonly PromptAttachment[];
  onAddAttachments?: (added: readonly PromptAttachment[]) => void;
  onRemoveAttachment?: (id: string) => void;
  onClearAttachments?: () => void;
  /** Project scope for `@` mention search and file uploads. */
  projectId?: string;
  /** Allow attaching workspace documents via the attach dialog. */
  allowDocuments?: boolean;

  /** Takes/batch selector (Create / Home). Omit to use ModeChips variations. */
  batch?: number;
  onBatchChange?: (next: number) => void;

  /** Chat-specific model, permissions, commands and thread draft seeding. */
  selectedLanguageModel?: LanguageModel;
  onLanguageModelChange?: (model: LanguageModel) => void;
  allowedProviders?: string[];
  requireToolSupport?: boolean;
  hideModelPicker?: boolean;
  commands?: readonly ChatCommand[];
  threadId?: string | null;

  /** Submission and execution state. */
  onSubmit: (
    payload: PromptSubmitPayload
  ) => void | boolean | Promise<void | boolean>;
  isLoading?: boolean;
  isStreaming?: boolean;
  isSubmitting?: boolean;
  onStop?: () => void;
  disabled?: boolean;
  /** Queue follow-up submissions while busy (Chat / assistants). */
  enableQueue?: boolean;
  /** Clear prompt and attachments after an accepted submission. */
  clearOnSubmit?: boolean;

  /**
   * Presentation host:
   * - `"card"` renders the rounded composer card (Chat, assistants, canvas dock).
   * - `"embedded"` drops the outer card border/shadow for hosts that provide
   *   their own container (Home floating card and Create header).
   */
  surface?: "card" | "embedded";
  /**
   * Floating Home layout: collapses to a compact single-line bar when idle and
   * places variable trays above the mode controls so expanding upward keeps
   * controls stationary.
   */
  floating?: boolean;
  /** Optional host error banner (e.g. Create batch send failure). */
  errorBanner?: React.ReactNode;
  /** Clear host-owned error state when the user edits or switches mode. */
  onClearError?: () => void;
  /** Optional className added to the inner container (e.g. `create-prompt-bar`). */
  containerClassName?: string;
}

const PromptBar: React.FC<PromptBarProps> = ({
  allowChat = false,
  mode: controlledMode,
  defaultMode,
  onModeChange,
  onKindChange,
  hideModeSwitch = false,
  value: controlledValue,
  onValueChange,
  textareaRef: externalTextareaRef,
  placeholder: placeholderOverride,
  ariaLabel,
  autoFocus = true,
  attachments: controlledAttachments,
  onAddAttachments,
  onRemoveAttachment,
  onClearAttachments,
  projectId,
  allowDocuments = false,
  batch,
  onBatchChange,
  selectedLanguageModel,
  onLanguageModelChange,
  allowedProviders,
  requireToolSupport,
  hideModelPicker = false,
  commands = NO_COMMANDS,
  threadId,
  onSubmit,
  isLoading = false,
  isStreaming = false,
  isSubmitting = false,
  onStop,
  disabled = false,
  enableQueue = false,
  clearOnSubmit = true,
  surface = "card",
  floating = false,
  errorBanner,
  onClearError,
  containerClassName
}) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const styles = useMemo(() => createMediaComposerStyles(theme), [theme]);
  const autoFocusEnabled = useAutoFocusEnabled();

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const assignTextareaRef = useCallback(
    (node: HTMLTextAreaElement | null) => {
      textareaRef.current = node;
      if (typeof externalTextareaRef === "function") {
        externalTextareaRef(node);
      } else if (externalTextareaRef) {
        (
          externalTextareaRef as { current: HTMLTextAreaElement | null }
        ).current = node;
      }
    },
    [externalTextareaRef]
  );
  const composeCardRef = useRef<HTMLDivElement>(null);
  const modelPickerRef = useRef<ModelPickerHandle>(null);

  // Prompt state (controlled on Create/Home, uncontrolled on Chat/assistants).
  const isControlledValue = controlledValue !== undefined;
  const [internalPrompt, setInternalPrompt] = useState("");
  const storedPrompt = isControlledValue ? controlledValue : internalPrompt;
  const storedPromptRef = useRef(storedPrompt);
  storedPromptRef.current = storedPrompt;

  const setStoredPrompt = useCallback(
    (next: string | ((current: string) => string)) => {
      if (isControlledValue) {
        const resolved =
          typeof next === "function" ? next(storedPromptRef.current) : next;
        storedPromptRef.current = resolved;
        onValueChange?.(resolved);
      } else {
        setInternalPrompt((current) => {
          const resolved = typeof next === "function" ? next(current) : next;
          storedPromptRef.current = resolved;
          return resolved;
        });
      }
    },
    [isControlledValue, onValueChange]
  );

  // Attachments state (controlled on Create/Home, uncontrolled on Chat/assistants).
  const isControlledAttachments = controlledAttachments !== undefined;
  const [internalAttachments, setInternalAttachments] = useState<
    PromptAttachment[]
  >([]);
  const attachments = isControlledAttachments
    ? controlledAttachments
    : internalAttachments;
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;

  const addAttachmentsRaw = useCallback(
    (added: readonly PromptAttachment[]) => {
      if (added.length === 0) {
        return;
      }
      if (isControlledAttachments) {
        onAddAttachments?.(added);
      } else {
        setInternalAttachments((current) => dedupeAttachments(current, added));
      }
    },
    [isControlledAttachments, onAddAttachments]
  );

  const references = useMemo(
    () =>
      attachments
        .map(attachmentToCreateReference)
        .filter((item): item is CreateReference => item !== null),
    [attachments]
  );
  const referencesRef = useRef(references);
  referencesRef.current = references;

  // Non-asset or non-image/video files still render cleanly when switching modes.
  const referenceIds = useMemo(
    () => new Set(references.map((item) => item.assetId)),
    [references]
  );
  const nonReferenceAttachments = useMemo(
    () =>
      attachments.filter(
        (item) => !item.assetId || !referenceIds.has(item.assetId)
      ),
    [attachments, referenceIds]
  );

  // Mode state (controlled on Create/Home, uncontrolled on Chat/assistants).
  // Attachment-driven sub-modes (Image Edit, Image-to-Video, Reference-to-Video,
  // Retake) are inferred from `references` so removing or adding files updates
  // the effective mode without a dead-end sub-mode strip.
  const initialMode: PromptMode =
    defaultMode ?? (allowChat ? "chat" : "image");
  const [internalMode, setInternalMode] = useState<PromptMode>(initialMode);
  const lastKindModesRef = useRef<Record<CreateKind, CreateMode>>({
    ...DEFAULT_KIND_MODES
  });
  const rawMode: PromptMode = controlledMode ?? internalMode;
  const rawKind: PromptKind = promptKindOf(rawMode);

  const imageModel = useMediaGenerationStore((s) =>
    rawKind === "image" ? createModelFor("image", s) : null
  );
  const listedImageModel = useProviderModelLookup(
    "image",
    rawKind === "image" ? imageModel?.provider : null,
    rawKind === "image" ? imageModel?.id : null
  );
  const imageModelTasks = modelTasks(listedImageModel, imageModel);
  const imageModelSupportsReferences =
    rawKind === "image" && imageModelTasks.includes("image_to_image");

  const mode: PromptMode = useMemo(() => {
    if (rawMode === "chat") {
      return "chat";
    }
    return inferCreateMode(createKindOf(rawMode), references, rawMode, {
      supportsImageReferences: imageModelSupportsReferences
    });
  }, [rawMode, references, imageModelSupportsReferences]);
  const isChatMode = mode === "chat";
  const mediaMode: CreateMode | null = isChatMode ? null : mode;
  const kind = promptKindOf(mode);
  const hasVideoAttachment = useMemo(
    () => references.some((item) => referenceKind(item) === "video"),
    [references]
  );

  useEffect(() => {
    if (rawMode !== mode) {
      if (controlledMode === undefined) {
        setInternalMode(mode);
      }
      onModeChange?.(mode);
    }
  }, [rawMode, mode, controlledMode, onModeChange]);

  useEffect(() => {
    if (mode !== "chat") {
      lastKindModesRef.current[createKindOf(mode)] = mode;
    }
  }, [mode]);

  // Blocker, floating idle collapse, container width.
  const [blocker, setBlocker] = useState<CreateBlocker | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [cardWidth, setCardWidth] = useState(0);
  const isBusy = isLoading || isStreaming;

  const clearMessages = useCallback(() => {
    setBlocker(null);
    onClearError?.();
  }, [onClearError]);

  const removeAttachment = useCallback(
    (id: string) => {
      const remainingRefs = attachmentsRef.current
        .filter((item) => item.id !== id && item.assetId !== id)
        .map(attachmentToCreateReference)
        .filter((item): item is CreateReference => item !== null);
      if (isControlledAttachments) {
        onRemoveAttachment?.(id);
      } else {
        setInternalAttachments((current) =>
          current.filter((item) => item.id !== id && item.assetId !== id)
        );
      }
      clearMessages();
      if (mode === "chat") {
        return;
      }
      const nextMode = inferCreateMode(createKindOf(mode), remainingRefs, mode, {
        supportsImageReferences: imageModelSupportsReferences
      });
      if (nextMode !== mode) {
        if (controlledMode === undefined) {
          setInternalMode(nextMode);
        }
        onModeChange?.(nextMode);
      }
    },
    [
      isControlledAttachments,
      onRemoveAttachment,
      clearMessages,
      mode,
      imageModelSupportsReferences,
      controlledMode,
      onModeChange
    ]
  );

  const clearAttachments = useCallback(() => {
    if (isControlledAttachments) {
      onClearAttachments?.();
    } else {
      setInternalAttachments([]);
    }
    clearMessages();
    if (mode === "chat") {
      return;
    }
    const nextMode = inferCreateMode(createKindOf(mode), [], mode, {
      supportsImageReferences: imageModelSupportsReferences
    });
    if (nextMode !== mode) {
      if (controlledMode === undefined) {
        setInternalMode(nextMode);
      }
      onModeChange?.(nextMode);
    }
  }, [
    isControlledAttachments,
    onClearAttachments,
    clearMessages,
    mode,
    imageModelSupportsReferences,
    controlledMode,
    onModeChange
  ]);

  const selectMode = useCallback(
    (next: PromptMode) => {
      if (controlledMode === undefined) {
        setInternalMode(next);
      }
      onModeChange?.(next);
      clearMessages();
    },
    [controlledMode, onModeChange, clearMessages]
  );

  const selectKind = useCallback(
    (nextKind: PromptKind) => {
      if (nextKind === "chat") {
        if (onKindChange) {
          onKindChange("chat");
        } else {
          if (controlledMode === undefined) {
            setInternalMode("chat");
          }
          onModeChange?.("chat");
        }
      } else if (onKindChange) {
        onKindChange(nextKind, {
          supportsImageReferences:
            nextKind === "image" ? imageModelSupportsReferences : false
        });
      } else {
        const preferred =
          nextKind === "image" ? undefined : lastKindModesRef.current[nextKind];
        const nextMode = inferCreateMode(
          nextKind,
          referencesRef.current,
          preferred,
          {
            supportsImageReferences:
              nextKind === "image" ? imageModelSupportsReferences : false
          }
        );
        if (controlledMode === undefined) {
          setInternalMode(nextMode);
        }
        onModeChange?.(nextMode);
      }
      clearMessages();
    },
    [
      controlledMode,
      imageModelSupportsReferences,
      onKindChange,
      onModeChange,
      clearMessages
    ]
  );

  // Textarea auto-height + live card width tracking.
  const adjustHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) {
      return;
    }
    const max = isMobile
      ? MOBILE_TEXTAREA_MAX_HEIGHT
      : TEXTAREA_MAX_HEIGHT;
    el.style.height = "auto";
    const measured = el.scrollHeight;
    if (measured <= 0) {
      el.style.height = "";
      el.style.overflowY = "hidden";
      return;
    }
    el.style.height = `${Math.min(measured, max)}px`;
    el.style.overflowY = measured > max ? "auto" : "hidden";
  }, [isMobile]);

  useLayoutEffect(() => {
    const el = composeCardRef.current;
    if (!el || typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(([entry]) => {
      const nextWidth = entry.contentRect.width;
      setCardWidth(nextWidth);
      if (nextWidth > 0) {
        adjustHeight();
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [adjustHeight]);

  const isCompact = isMobile || (cardWidth > 0 && cardWidth < NARROW_CARD_WIDTH);
  const isPermissionCompact =
    cardWidth > 0 && cardWidth < PERMISSION_COMPACT_CARD_WIDTH;
  const shrinksChips =
    !isMobile && cardWidth >= WRAP_CARD_WIDTH && cardWidth < SHRINK_CARD_WIDTH;

  // Chat store bindings (guarded so Create/Home surfaces with minimal store mocks stay clean).
  const storeLanguageModel = useGlobalChatStore((s) =>
    allowChat && typeof s.getSelectedModel === "function"
      ? s.getSelectedModel(threadId ?? s.currentThreadId)
      : undefined
  );
  const permissionMode = useGlobalChatStore((s) =>
    allowChat && typeof s.getPermissionMode === "function"
      ? s.getPermissionMode(threadId ?? s.currentThreadId)
      : "default"
  );
  const currentThreadId = useGlobalChatStore((s) =>
    allowChat ? s.currentThreadId : null
  );
  const setPermissionMode = useGlobalChatStore((s) =>
    allowChat ? s.setPermissionMode : undefined
  );

  // Active model & provider capabilities.
  const chatModel = selectedLanguageModel ?? storeLanguageModel;
  const selectedMediaModel = useMediaGenerationStore((s) =>
    mediaMode ? createModelFor(mediaMode, s) : null
  );
  const hasMediaModel = Boolean(
    selectedMediaModel?.id && selectedMediaModel.provider
  );
  const needsChatModel = isChatMode && !isModelSelected(chatModel);
  const needsMediaModel = !isChatMode && !hasMediaModel;

  const listedVideoModel = useProviderModelLookup(
    "video",
    mode === "video" || mode === "image_to_video"
      ? selectedMediaModel?.provider
      : null,
    mode === "video" || mode === "image_to_video"
      ? selectedMediaModel?.id
      : null
  );
  const videoModelTasks = modelTasks(
    listedVideoModel,
    mode === "video" || mode === "image_to_video" ? selectedMediaModel : null
  );
  const supportsImageReferences =
    mode === "image" && imageModelSupportsReferences;
  const supportsReferenceToVideo =
    (mode === "video" || mode === "image_to_video") &&
    videoModelTasks.includes("reference_to_video");

  const providerSetup = useModeProviderSetup(mode);
  const extensionAlerts = usePromptExtensionAlerts(
    !isChatMode ? (selectedMediaModel?.provider ?? null) : null
  );

  const openModelPicker = useCallback(() => {
    modelPickerRef.current?.open();
  }, []);

  // Attaching files in media modes infers the matching sub-mode:
  // `image` -> `image_edit` (unless the model supports `image_to_image`),
  // `video` -> `image_to_video` -> `reference_to_video`, or `retake` for clips.
  const attachWithModeSwitch = useCallback(
    (added: readonly PromptAttachment[]) => {
      if (added.length === 0) {
        return;
      }
      addAttachmentsRaw(added);
      clearMessages();
      if (mode === "chat") {
        return;
      }
      const addedRefs = added
        .map(attachmentToCreateReference)
        .filter((item): item is CreateReference => item !== null);
      if (addedRefs.length === 0) {
        return;
      }
      const next = inferCreateMode(
        createKindOf(mode),
        [...referencesRef.current, ...addedRefs],
        mode,
        { supportsImageReferences: imageModelSupportsReferences }
      );
      if (next === mode) {
        return;
      }
      const mediaState = useMediaGenerationStore.getState();
      const activeVideoModel =
        mode === "video"
          ? mediaState.video.model
          : mode === "image_to_video"
            ? mediaState.imageToVideo.model
            : null;
      if (
        next === "reference_to_video" &&
        activeVideoModel &&
        supportsReferenceToVideo
      ) {
        if (listedVideoModel) {
          mediaState.setReferenceToVideoParams(
            videoModelPatch(listedVideoModel, mediaState.referenceToVideo)
          );
        } else {
          mediaState.setReferenceToVideoParams({ model: activeVideoModel });
        }
      } else if (
        next === "image_to_video" &&
        activeVideoModel &&
        !mediaState.imageToVideo.model &&
        videoModelTasks.includes("image_to_video")
      ) {
        if (listedVideoModel) {
          mediaState.setImageToVideoParams(
            videoModelPatch(listedVideoModel, mediaState.imageToVideo)
          );
        } else {
          mediaState.setImageToVideoParams({ model: activeVideoModel });
        }
      }
      if (controlledMode === undefined) {
        setInternalMode(next);
      }
      onModeChange?.(next);
    },
    [
      addAttachmentsRaw,
      clearMessages,
      mode,
      imageModelSupportsReferences,
      supportsReferenceToVideo,
      listedVideoModel,
      videoModelTasks,
      controlledMode,
      onModeChange
    ]
  );

  const handleDroppedFiles = useCallback(
    (files: DroppedFile[]) => {
      attachWithModeSwitch(files.map(attachmentFromDroppedFile));
    },
    [attachWithModeSwitch]
  );

  const { uploadFiles, isUploading } = useComposerAssetUpload(
    handleDroppedFiles,
    projectId
  );

  const {
    isDragging,
    handleDragEnter,
    handleDragOver,
    handleDragLeave,
    handleDrop
  } = useDragAndDrop(uploadFiles, handleDroppedFiles);

  // Attach menu / dialog.
  const [attachMenuAnchor, setAttachMenuAnchor] = useState<HTMLElement | null>(
    null
  );
  const [attachDialogOpen, setAttachDialogOpen] = useState(false);
  const openAttachDialog = useCallback(() => setAttachDialogOpen(true), []);
  const handlePlusClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      if (!isChatMode || hideModelPicker) {
        openAttachDialog();
        return;
      }
      setAttachMenuAnchor(event.currentTarget);
    },
    [isChatMode, hideModelPicker, openAttachDialog]
  );
  const closeAttachMenu = useCallback(() => setAttachMenuAnchor(null), []);

  const attachFocusPending = useRef(false);
  const closeAttachDialog = useCallback(() => {
    setAttachDialogOpen(false);
    attachFocusPending.current = true;
  }, []);
  useEffect(() => {
    if (!attachDialogOpen && attachFocusPending.current) {
      attachFocusPending.current = false;
      textareaRef.current?.focus();
    }
  }, [attachDialogOpen]);

  const handleSelectAsset = useCallback(
    (asset: Asset) => {
      attachWithModeSwitch([attachmentFromAsset(asset)]);
    },
    [attachWithModeSwitch]
  );

  // In media modes, entity tokens stay in the stored prompt while the textarea
  // shows only human words and `MentionedEntities` renders the entity chips.
  // In chat mode, tokens and document links insert inline at the caret.
  const separateEntityTokens = !isChatMode;
  const { text: splitText, entityIds: splitEntityIds } = useMemo(
    () =>
      separateEntityTokens
        ? splitPromptEntities(storedPrompt)
        : { text: storedPrompt, entityIds: [] as string[] },
    [separateEntityTokens, storedPrompt]
  );
  const visiblePrompt = separateEntityTokens ? splitText : storedPrompt;

  const setVisiblePrompt = useCallback(
    (nextText: string) => {
      if (separateEntityTokens) {
        const { entityIds } = splitPromptEntities(storedPromptRef.current);
        setStoredPrompt(joinPromptEntities(nextText, entityIds));
      } else {
        setStoredPrompt(nextText);
      }
      clearMessages();
    },
    [separateEntityTokens, setStoredPrompt, clearMessages]
  );

  const insertCaretPending = useRef<number | null>(null);
  const insertReferenceAtCaret = useCallback(
    (reference: string) => {
      const current = storedPromptRef.current;
      const caret = textareaRef.current?.selectionStart ?? current.length;
      const next = insertPromptReference(current, caret, reference);
      insertCaretPending.current = next.caret;
      setStoredPrompt(next.value);
      clearMessages();
    },
    [setStoredPrompt, clearMessages]
  );

  const handleSelectEntityFromMedia = useCallback(
    (entity: Entity) => {
      const { text, entityIds } = splitPromptEntities(storedPromptRef.current);
      const nextIds = entityIds.includes(entity.id)
        ? entityIds
        : [...entityIds, entity.id];
      setStoredPrompt(joinPromptEntities(text, nextIds));
      clearMessages();
    },
    [setStoredPrompt, clearMessages]
  );

  const handleSelectEntityFromDialog = useCallback(
    (entity: Entity) => {
      if (separateEntityTokens) {
        handleSelectEntityFromMedia(entity);
      } else {
        insertReferenceAtCaret(entityToUri(entity));
      }
    },
    [
      separateEntityTokens,
      handleSelectEntityFromMedia,
      insertReferenceAtCaret
    ]
  );

  const handleSelectDocumentFromDialog = useCallback(
    (document: AttachedDocument) => {
      insertReferenceAtCaret(
        `[${document.name.replace(/[[\]]/g, "")}](${document.uri})`
      );
    },
    [insertReferenceAtCaret]
  );

  const setMentionedEntitiesValue = useCallback(
    (next: string) => {
      if (separateEntityTokens) {
        setStoredPrompt(
          joinPromptEntities(splitText, splitPromptEntities(next).entityIds)
        );
      } else {
        setStoredPrompt(next);
      }
    },
    [separateEntityTokens, setStoredPrompt, splitText]
  );

  const {
    mentionMenu,
    handleKeyDown: handleMentionKeyDown,
    isOpen: isMentionOpen
  } = useTextareaAssetMention({
    textareaRef,
    value: visiblePrompt,
    setValue: setVisiblePrompt,
    onSelectAsset: handleSelectAsset,
    onSelectEntity: separateEntityTokens
      ? handleSelectEntityFromMedia
      : undefined,
    includeEntities: true,
    projectId
  });

  // Slash commands (active only in Chat mode).
  const slashCommands = useMemo((): ChatCommand[] => {
    if (!allowChat || !isChatMode) {
      return NO_COMMANDS as ChatCommand[];
    }
    const own: ChatCommand[] = [];
    if (!hideModelPicker) {
      own.push({
        name: "model",
        description: t("i18n-next54.composer.commands.model"),
        run: openModelPicker,
        whileBusy: true
      });
      own.push({
        name: "mode",
        description: t("i18n-next54.composer.commands.mode"),
        run: (argument) => {
          const next = argument
            ? PERMISSION_MODES.find((item) => item === argument.toLowerCase())
            : PERMISSION_MODES[
                (PERMISSION_MODES.indexOf(permissionMode) + 1) %
                  PERMISSION_MODES.length
              ];
          if (!next) {
            return `/mode ${argument}`;
          }
          setPermissionMode?.(threadId ?? currentThreadId, next);
        },
        whileBusy: true
      });
    }
    return [...own, ...commands];
  }, [
    allowChat,
    isChatMode,
    hideModelPicker,
    commands,
    openModelPicker,
    permissionMode,
    setPermissionMode,
    threadId,
    currentThreadId,
    t
  ]);

  const skillHandlerRef = useRef<SkillBridgeHandle>({
    handleKeyDown: () => false
  });
  const [skillMenuState, setSkillMenuState] = useState<{
    isOpen: boolean;
    menuId: string;
  }>({ isOpen: false, menuId: "" });

  const {
    record: recordHistory,
    handleKeyDown: handleHistoryKeyDown,
    resetNavigation: resetHistoryNavigation
  } = usePromptHistory({
    value: visiblePrompt,
    setValue: setVisiblePrompt,
    textareaRef
  });

  // Caret + height restoration after draft seed or reference insertion.
  const seedCaretPending = useRef(false);
  useLayoutEffect(() => {
    adjustHeight();
    const insertCaret = insertCaretPending.current;
    if (insertCaret !== null) {
      insertCaretPending.current = null;
      const el = textareaRef.current;
      el?.focus();
      el?.setSelectionRange(insertCaret, insertCaret);
    }
    if (!seedCaretPending.current) {
      return;
    }
    seedCaretPending.current = false;
    const el = textareaRef.current;
    if (!el) {
      return;
    }
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [visiblePrompt, placeholderOverride, adjustHeight]);

  useEffect(() => {
    if (autoFocus && autoFocusEnabled) {
      textareaRef.current?.focus();
    }
  }, [autoFocus, autoFocusEnabled]);

  // Thread draft / attachment seeding from ChatDraftStore.
  const takeDraft = useChatDraftStore((s) => s.takeDraft);
  const pendingDraft = useChatDraftStore((s) =>
    threadId ? s.drafts[threadId] : undefined
  );
  useEffect(() => {
    if (!threadId || pendingDraft === undefined) {
      return;
    }
    const draft = takeDraft(threadId);
    if (draft === undefined) {
      return;
    }
    setStoredPrompt((current) => (current ? `${current}\n${draft}` : draft));
    seedCaretPending.current = true;
  }, [pendingDraft, threadId, takeDraft, setStoredPrompt]);

  const takeAttachments = useChatDraftStore((s) => s.takeAttachments);
  const pendingAttachments = useChatDraftStore((s) =>
    threadId ? s.attachments[threadId] : undefined
  );
  useEffect(() => {
    if (!threadId || pendingAttachments === undefined) {
      return;
    }
    const files = takeAttachments(threadId);
    if (!files || files.length === 0) {
      return;
    }
    attachWithModeSwitch(files.map(attachmentFromDroppedFile));
  }, [attachWithModeSwitch, pendingAttachments, takeAttachments, threadId]);

  // Queue support for streaming Chat / assistant surfaces.
  const submitRef = useRef(onSubmit);
  submitRef.current = onSubmit;
  const activePayloadRef = useRef<PromptSubmitPayload | null>(null);

  const handleQueuedSend = useCallback(
    (
      content: MessageContent[],
      promptText: string,
      mediaGeneration?: MediaGenerationRequest
    ) => {
      const pending = activePayloadRef.current;
      activePayloadRef.current = null;
      if (pending && pending.prompt === promptText) {
        return submitRef.current(pending);
      }
      const queuedMode: PromptMode =
        mediaGeneration && mediaGeneration.mode !== "chat"
          ? (mediaGeneration.mode as CreateMode)
          : "chat";
      return submitRef.current({
        mode: queuedMode,
        prompt: promptText,
        content,
        references: referencesRef.current,
        mediaGeneration:
          queuedMode !== "chat" ? mediaGeneration : undefined,
        supportsImageReferences: false,
        batch: batch ?? 1
      });
    },
    [batch]
  );

  const { queuedMessage, sendMessage: queueSend, cancelQueued, sendQueuedNow } =
    useMessageQueue({
      isLoading: enableQueue ? isLoading : false,
      isStreaming: enableQueue ? isStreaming : false,
      onSendMessage: handleQueuedSend,
      onStop,
      textareaRef
    });

  const placeholder = useMemo(() => {
    if (placeholderOverride) {
      return placeholderOverride;
    }
    if (!isChatMode) {
      return t(`create_view.placeholder.${mode}`);
    }
    if (permissionMode === "plan") {
      return isMobile
        ? t("i18n-next54.composer.placeholder.planShort")
        : t("i18n-next54.composer.placeholder.plan");
    }
    return isMobile
      ? t("i18n-next54.composer.placeholder.messageShort")
      : t("i18n-next54.composer.placeholder.message");
  }, [isChatMode, isMobile, mode, placeholderOverride, permissionMode, t]);

  const canSendChat =
    !isUploading &&
    (storedPrompt.trim().length > 0 || attachments.length > 0);

  const dispatchPayload = useCallback(
    async (payload: PromptSubmitPayload): Promise<boolean> => {
      if (enableQueue) {
        activePayloadRef.current = payload;
        return queueSend(payload.content, payload.prompt, payload.mediaGeneration);
      }
      const result = await submitRef.current(payload);
      return result !== false;
    },
    [enableQueue, queueSend]
  );

  // Unified submit for Chat and all 9 media modes.
  const submitPrompt = useCallback(
    async (text: string, draft: string = text) => {
      if (disabled || isUploading) {
        return;
      }

      if (mode === "chat") {
        if (text.trim().length === 0 && attachmentsRef.current.length === 0) {
          return;
        }
        const parsed =
          attachmentsRef.current.length === 0 ? parseCommand(text) : null;
        const command = parsed
          ? slashCommands.find((item) => item.name === parsed.name)
          : undefined;
        if (parsed && command) {
          if (!command.whileBusy && (isLoading || isStreaming)) {
            return;
          }
          recordHistory(text);
          setStoredPrompt((current) => (current === draft ? "" : current));
          const replacement = await command.run(parsed.argument);
          if (typeof replacement === "string") {
            setStoredPrompt(replacement);
            textareaRef.current?.focus();
          }
          return;
        }
        if (providerSetup.needsSetup) {
          providerSetup.openSetup();
          return;
        }
        if (needsChatModel) {
          openModelPicker();
          return;
        }
        const content: MessageContent[] = [];
        if (text.trim().length > 0) {
          content.push({ type: "text", text });
        }
        const fileContents = attachmentsRef.current.map(
          attachmentToMessageContent
        );
        const accepted = await dispatchPayload({
          mode: "chat",
          prompt: text,
          content: [...content, ...fileContents],
          references: referencesRef.current,
          supportsImageReferences: false,
          batch: 1
        });
        if (accepted) {
          recordHistory(text);
          if (clearOnSubmit) {
            setStoredPrompt((current) => (current === draft ? "" : current));
            clearAttachments();
          }
        }
        return;
      }

      // Media mode submission (Home, Create, Chat, or editor assistant).
      if (providerSetup.needsSetup) {
        providerSetup.openSetup();
        return;
      }
      const mediaSettings = useMediaGenerationStore.getState();
      const missing = createBlocker(
        mode,
        mediaSettings,
        text,
        referencesRef.current
      );
      setBlocker(missing);
      if (missing === "no-model") {
        openModelPicker();
      }
      if (missing) {
        return;
      }

      const trimmed = text.trim();
      const mediaGeneration = buildMediaGenerationRequest(mode, mediaSettings);
      const content: MessageContent[] = [];
      if (trimmed.length > 0) {
        content.push({ type: "text", text: trimmed });
      }
      const fileContents = attachmentsRef.current.map(
        attachmentToMessageContent
      );
      const accepted = await dispatchPayload({
        mode,
        prompt: trimmed,
        content: [...content, ...fileContents],
        references: referencesRef.current,
        mediaGeneration,
        supportsImageReferences,
        batch: batch ?? 1
      });
      if (accepted) {
        recordHistory(separateEntityTokens ? splitPromptEntities(text).text : text);
        setBlocker(null);
        if (clearOnSubmit) {
          setStoredPrompt((current) => (current === draft ? "" : current));
          clearAttachments();
        }
      }
    },
    [
      disabled,
      isUploading,
      mode,
      slashCommands,
      isLoading,
      isStreaming,
      recordHistory,
      setStoredPrompt,
      providerSetup,
      needsChatModel,
      openModelPicker,
      dispatchPayload,
      clearOnSubmit,
      clearAttachments,
      supportsImageReferences,
      batch,
      separateEntityTokens
    ]
  );

  // Voice dictation (available across Home, Create, Chat and editor assistants).
  const handleVoiceTranscript = useCallback(
    (transcript: string) => {
      if (separateEntityTokens) {
        const { text, entityIds } = splitPromptEntities(storedPromptRef.current);
        setStoredPrompt(
          joinPromptEntities(appendVoiceTranscript(text, transcript), entityIds)
        );
      } else {
        setStoredPrompt((current) => appendVoiceTranscript(current, transcript));
      }
      clearMessages();
      seedCaretPending.current = true;
    },
    [separateEntityTokens, setStoredPrompt, clearMessages]
  );

  const handleVoiceSubmit = useCallback(
    (transcript: string) => {
      const currentStored = storedPromptRef.current;
      const nextStored = separateEntityTokens
        ? (() => {
            const { text, entityIds } = splitPromptEntities(currentStored);
            return joinPromptEntities(
              appendVoiceTranscript(text, transcript),
              entityIds
            );
          })()
        : appendVoiceTranscript(currentStored, transcript);
      if (isUploading) {
        setStoredPrompt(nextStored);
        seedCaretPending.current = true;
        return;
      }
      setStoredPrompt(nextStored);
      void submitPrompt(nextStored, nextStored);
    },
    [separateEntityTokens, isUploading, setStoredPrompt, submitPrompt]
  );

  const voice = useVoiceInput({
    onTranscript: handleVoiceTranscript,
    onSubmitTranscript: handleVoiceSubmit
  });
  const isVoiceActive = voice.phase !== "idle";

  const prevVoicePhaseRef = useRef(voice.phase);
  useEffect(() => {
    const prev = prevVoicePhaseRef.current;
    prevVoicePhaseRef.current = voice.phase;
    if (autoFocusEnabled && voice.phase !== "idle" && voice.phase !== prev) {
      textareaRef.current?.focus();
    }
  }, [autoFocusEnabled, voice.phase]);

  const handleVoiceCancel = useCallback(() => {
    voice.cancelRecording();
    if (autoFocusEnabled) {
      textareaRef.current?.focus();
    }
  }, [autoFocusEnabled, voice]);

  const handleSend = useCallback(() => {
    if (disabled) {
      return;
    }
    if (voice.requestSend()) {
      return;
    }
    void submitPrompt(storedPromptRef.current);
  }, [disabled, submitPrompt, voice]);

  const handlePaste = useCallback(
    (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const items = e.clipboardData?.items;
      if (!items) {
        return;
      }
      const imageFiles: File[] = [];
      for (const item of Array.from(items)) {
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            imageFiles.push(file);
          }
        }
      }
      if (imageFiles.length > 0) {
        e.preventDefault();
        uploadFiles(imageFiles);
      }
    },
    [uploadFiles]
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (
        e.key === "Enter" &&
        (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229)
      ) {
        return;
      }
      if (handleMentionKeyDown(e)) {
        return;
      }
      if (isChatMode && skillHandlerRef.current.handleKeyDown(e)) {
        return;
      }
      if (e.key === "Escape" && isBusy && onStop) {
        e.preventDefault();
        onStop();
        return;
      }
      if (handleHistoryKeyDown(e)) {
        return;
      }
      if (e.key === "Enter") {
        if (e.shiftKey) {
          return;
        }
        if (!e.altKey) {
          e.preventDefault();
          handleSend();
        }
      }
    },
    [
      handleMentionKeyDown,
      isChatMode,
      handleHistoryKeyDown,
      handleSend,
      isBusy,
      onStop
    ]
  );

  // Floating Home compact idle state.
  const inputBlocker =
    blocker === "no-image" ||
    blocker === "no-video" ||
    blocker === "no-reference"
      ? blocker
      : null;

  const hasVariableTray = Boolean(
    (providerSetup.needsSetup && providerSetup.reason) ||
      (!providerSetup.needsSetup && (needsChatModel || needsMediaModel)) ||
      (!providerSetup.needsSetup && !isChatMode && hasMediaModel && extensionAlerts.hasBanner) ||
      (!isChatMode && (Boolean(CREATE_INPUT_NEEDS[mode]) || references.length > 0)) ||
      (isChatMode && attachments.length > 0) ||
      (!isChatMode && nonReferenceAttachments.length > 0) ||
      inputBlocker ||
      (floating && errorBanner)
  );

  const canCollapse =
    floating &&
    !visiblePrompt.trim() &&
    splitEntityIds.length === 0 &&
    attachments.length === 0 &&
    !hasVariableTray &&
    !blocker &&
    !errorBanner &&
    !isDragging &&
    !attachDialogOpen &&
    !isMentionOpen &&
    !isVoiceActive &&
    !isSubmitting &&
    !isBusy;
  const isCompactIdle = canCollapse && !expanded;

  const handleFocusCapture = useCallback(() => {
    if (floating) {
      setExpanded(true);
    }
  }, [floating]);

  const handleBlurCapture = useCallback(
    (event: React.FocusEvent<HTMLDivElement>) => {
      if (!floating) {
        return;
      }
      const nextTarget = event.relatedTarget as Node | null;
      if (nextTarget && event.currentTarget.contains(nextTarget)) {
        return;
      }
      if (
        typeof document !== "undefined" &&
        document.querySelector(
          ".MuiPopover-root, .MuiDialog-root, .asset-mention-menu"
        )
      ) {
        return;
      }
      setExpanded(false);
    },
    [floating]
  );

  const chatProviderLabel = useMemo(() => {
    if (!chatModel || !isModelSelected(chatModel)) {
      return t("i18n-next54.composer.selectModel");
    }
    return chatModel.name || chatModel.id;
  }, [chatModel, t]);

  const batchOptions: MediaOption<number>[] = useMemo(
    () =>
      CREATE_BATCH_OPTIONS.map((count) => ({
        id: count,
        label: `${count}`,
        description: t("create_view.takes", { count }),
        icon: <AppsIcon fontSize="small" />
      })),
    [t]
  );

  const removeCallbacks = useMemo(
    () =>
      new Map(
        attachments.map((item) => [item.id, () => removeAttachment(item.id)])
      ),
    [attachments, removeAttachment]
  );

  const isDisabled = disabled || isBusy;

  const generateButton = (
    <EditorButton
      variant="contained"
      color="primary"
      size="large"
      startIcon={<AutoAwesomeIcon />}
      loading={isSubmitting}
      disabled={disabled || isUploading}
      onClick={handleSend}
      sx={{
        fontWeight: FONT_WEIGHT.semibold,
        borderRadius: BORDER_RADIUS.pill,
        px: SPACING.lg,
        flexShrink: 0
      }}
    >
      {t("create_view.generate")}
    </EditorButton>
  );

  const showModeSwitch = !hideModeSwitch && !hideModelPicker;

  const modeRow = showModeSwitch ? (
    <PromptModeSwitch
      mode={mode}
      allowChat={allowChat}
      hasVideoAttachment={hasVideoAttachment}
      compact={isCompact}
      onKindChange={selectKind}
      onModeChange={selectMode}
    />
  ) : null;

  const variableTray = hasVariableTray ? (
    <FlexColumn
      gap={SPACING.sm}
      className={`create-variable-tray${floating ? " floating-tray" : ""}`}
    >
      {providerSetup.needsSetup && providerSetup.reason && (
        <ModeProviderSetupBanner
          reason={providerSetup.reason}
          onConnect={providerSetup.openSetup}
        />
      )}
      {!providerSetup.needsSetup && needsChatModel && (
        <SelectModelBanner
          reason={t("i18n-next54.composer.pickModel", {
            kind: "language",
            action: t("i18n-next54.composer.send").toLocaleLowerCase()
          })}
          onSelect={openModelPicker}
        />
      )}
      {!providerSetup.needsSetup && needsMediaModel && mediaMode && (
        <SelectModelBanner
          reason={t(`create_view.blocker.noModel.${mediaMode}`)}
          onSelect={openModelPicker}
        />
      )}
      {!providerSetup.needsSetup &&
        !isChatMode &&
        hasMediaModel &&
        extensionAlerts.hasBanner && (
          <PromptExtensionBanner
            extensionStatus={extensionAlerts.extensionStatus}
            needsExtension={extensionAlerts.needsExtension}
            extensionMismatch={extensionAlerts.extensionMismatch}
          />
        )}
      {!isChatMode && mediaMode && (
        <CreateReferences
          mode={mediaMode}
          references={references}
          supportsImageReferences={supportsImageReferences}
          uploading={isUploading}
          onAdd={openAttachDialog}
          onRemove={removeAttachment}
        />
      )}
      {(isChatMode ? attachments : nonReferenceAttachments).length > 0 && (
        <div className="media-file-preview-row">
          {(isChatMode ? attachments : nonReferenceAttachments).map((item) => (
            <FilePreview
              key={item.id}
              file={attachmentToDroppedFile(item)}
              onRemove={removeCallbacks.get(item.id)!}
            />
          ))}
        </div>
      )}
      {inputBlocker && mediaMode && (
        <Caption color="error">
          {t(`create_view.blocker.needsInput.${mediaMode}`)}
        </Caption>
      )}
      {floating && errorBanner}
    </FlexColumn>
  ) : null;

  const cardClasses = [
    "media-compose-card",
    surface === "embedded" ? "embedded" : "",
    floating ? "floating" : "",
    isDragging ? "dragging" : "",
    containerClassName ?? ""
  ]
    .filter(Boolean)
    .join(" ");

  const chipRowClasses = [
    "media-chip-row",
    !isChatMode ? "media-mode create-settings-row" : "",
    isCompact ? "narrow" : "",
    shrinksChips ? "shrink" : ""
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div css={styles} className="media-chat-composer">
      {allowChat && <ChatFirstRunSeeder />}
      {mediaMode && <MediaDefaultsSeeder mode={mediaMode} />}

      <div
        ref={composeCardRef}
        className={cardClasses}
        data-compact={isCompactIdle || undefined}
        data-dragging={isDragging || undefined}
        onFocusCapture={handleFocusCapture}
        onBlurCapture={handleBlurCapture}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {!isCompactIdle &&
          (floating ? (
            <>
              {variableTray}
              {modeRow}
            </>
          ) : (
            <>
              {modeRow}
              {variableTray}
            </>
          ))}

        {isChatMode && (
          <MentionedEntities
            value={storedPrompt}
            setValue={setMentionedEntitiesValue}
          />
        )}

        <div className={`prompt-input-row${isCompactIdle ? " compact" : ""}`}>
          {isCompactIdle && (
            <EditorButton
              variant="outlined"
              color="inherit"
              size="small"
              startIcon={promptKindIcon(kind)}
              onClick={() => setExpanded(true)}
              aria-expanded={false}
              aria-label={
                kind === "chat"
                  ? t("i18n-next54.composer.mode.chat")
                  : t(`create_view.kinds.${kind}`)
              }
              className="prompt-kind-button"
              sx={{
                ...TYPOGRAPHY.sans.label,
                flexShrink: 0,
                height: CONTROL.height.lg,
                borderRadius: BORDER_RADIUS.pill,
                px: SPACING.md
              }}
            >
              <span className="prompt-kind-label">
                {kind === "chat"
                  ? t("i18n-next54.composer.mode.chat")
                  : t(`create_view.kinds.${kind}`)}
              </span>
            </EditorButton>
          )}
          <textarea
            ref={assignTextareaRef}
            className="media-compose-input"
            aria-label={
              ariaLabel ??
              (isChatMode
                ? t("i18n-next54.composer.messagePrompt")
                : t("create_view.promptLabel"))
            }
            aria-expanded={isChatMode ? skillMenuState.isOpen : undefined}
            aria-controls={
              isChatMode && skillMenuState.isOpen
                ? skillMenuState.menuId
                : undefined
            }
            aria-invalid={blocker === "no-prompt" || undefined}
            value={visiblePrompt}
            onChange={(e) => {
              resetHistoryNavigation();
              setVisiblePrompt(e.target.value);
            }}
            onInput={adjustHeight}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={placeholder}
            rows={1}
            spellCheck={false}
            autoComplete="off"
          />
          {isCompactIdle && (
            <>
              <VoiceInputControl
                voice={voice}
                shortcutHost={composeCardRef}
                disabled={disabled}
              />
              {generateButton}
            </>
          )}
        </div>

        {!isChatMode && (
          <MentionedEntities
            value={storedPrompt}
            setValue={setMentionedEntitiesValue}
          />
        )}

        {blocker === "no-prompt" && (
          <Caption color="error" sx={{ px: surface === "embedded" ? 0 : SPACING.xs }}>
            {t("create_view.blocker.noPrompt")}
          </Caption>
        )}

        {mentionMenu}
        <ComposerAttachDialog
          open={attachDialogOpen}
          onClose={closeAttachDialog}
          onSelectAsset={handleSelectAsset}
          onSelectEntity={handleSelectEntityFromDialog}
          onSelectDocument={
            allowDocuments ? handleSelectDocumentFromDialog : undefined
          }
          onUploadFiles={uploadFiles}
        />
        {allowChat && isChatMode && (
          <ChatSkillMentionBridge
            textareaRef={textareaRef}
            value={visiblePrompt}
            setValue={setVisiblePrompt}
            commands={slashCommands}
            handlerRef={skillHandlerRef}
            onStateChange={setSkillMenuState}
          />
        )}

        {isVoiceActive && (
          <VoiceRecordingBar
            levelsRef={voice.levelsRef}
            durationMs={voice.durationMs}
            isTranscribing={voice.phase === "transcribing"}
            pendingSend={voice.pendingSend}
            onCancel={handleVoiceCancel}
          />
        )}

        {enableQueue && queuedMessage && (
          <FlexRow
            gap={SPACING.micro}
            align="center"
            sx={{ px: SPACING.xs, color: "text.secondary" }}
          >
            <Text size="small" color="secondary">
              {t("i18n-next54.composer.messageQueued", {
                prompt: queuedMessage.prompt.slice(0, 60)
              })}
            </Text>
            {(onStop || (!isLoading && !isStreaming)) && (
              <Text
                size="small"
                component="button"
                type="button"
                sx={{
                  ml: "auto",
                  background: "none",
                  border: "none",
                  padding: 0,
                  cursor: "pointer",
                  color: "primary.main"
                }}
                onClick={sendQueuedNow}
              >
                {t("i18n-next54.composer.sendNow")}
              </Text>
            )}
            <Text
              size="small"
              component="button"
              type="button"
              sx={{
                ml: 0,
                background: "none",
                border: "none",
                padding: 0,
                cursor: "pointer",
                color: "error.main"
              }}
              onClick={cancelQueued}
            >
              {t("common.cancel")}
            </Text>
          </FlexRow>
        )}

        {!isCompactIdle && (
          <div className={chipRowClasses}>
            <div className="media-chip-main">
              <MediaControlChip
                icon={
                  isUploading ? (
                    <LoadingSpinner inline size={16} color="inherit" />
                  ) : (
                    <AddIcon fontSize="small" />
                  )
                }
                title={
                  isUploading
                    ? t("i18n-next54.composer.uploading")
                    : t("i18n-next54.composer.addToMessage")
                }
                active={Boolean(attachMenuAnchor)}
                onClick={handlePlusClick}
                disabled={disabled}
                showChevron={false}
              />

              {isChatMode && !hideModelPicker && permissionMode !== "default" && (
                <PermissionSelector
                  threadId={threadId}
                  compact={isPermissionCompact}
                />
              )}

              {!isChatMode && mediaMode && (
                <>
                  <div className="create-mode-chips">
                    <ModeChips
                      mode={mediaMode}
                      openModelPickerRef={modelPickerRef}
                      hideVariations={batch !== undefined}
                    />
                  </div>
                  {batch !== undefined && onBatchChange && (
                    <OptionChip
                      menu="option"
                      icon={<AppsIcon fontSize="small" />}
                      label={t("create_view.takes", { count: batch })}
                      header={t("create_view.takesHeader")}
                      title={t("create_view.takesHeader")}
                      value={batch}
                      options={batchOptions}
                      onChange={onBatchChange}
                    />
                  )}
                </>
              )}
            </div>

            {isChatMode && !hideModelPicker && (
              <ContextMenu
                open={Boolean(attachMenuAnchor)}
                anchorEl={attachMenuAnchor}
                onClose={closeAttachMenu}
                anchorOrigin={{ vertical: "top", horizontal: "left" }}
                transformOrigin={{ vertical: "bottom", horizontal: "left" }}
                minWidth={260}
                paperSx={{ maxWidth: 320 }}
                slotProps={{
                  list: { "aria-label": t("i18n-next54.composer.addToMessage") }
                }}
              >
                <MenuItemPrimitive
                  label={t("i18n-next54.composer.attachFilesAndReferences", {
                    defaultValue: "Attach files or references…"
                  })}
                  icon={<AttachFileOutlinedIcon fontSize="small" />}
                  onClick={() => {
                    closeAttachMenu();
                    openAttachDialog();
                  }}
                />
                <ListSubheader>
                  {t("i18n-next22.chat.composer.permission.permissionMode")}
                </ListSubheader>
                {PERMISSION_MODE_OPTIONS.map((option) => {
                  const dotColor =
                    option.tone === "info"
                      ? theme.vars.palette.grey[500]
                      : option.tone === "success"
                        ? theme.vars.palette.grey[200]
                        : theme.vars.palette.grey[400];
                  return (
                    <MenuItemPrimitive
                      key={option.id}
                      label={t(
                        `i18n-next22.chat.composer.permission.modes.${option.labelKey}`
                      )}
                      secondary={t(
                        `i18n-next22.chat.composer.permission.modes.${option.descriptionKey}`
                      )}
                      icon={
                        <StatusDot
                          size="medium"
                          sx={{
                            bgcolor: dotColor,
                            boxShadow: `0 0 6px ${dotColor}`
                          }}
                        />
                      }
                      checkable="radio"
                      checked={permissionMode === option.id}
                      onClick={() => {
                        setPermissionMode?.(
                          threadId ?? currentThreadId,
                          option.id
                        );
                        closeAttachMenu();
                      }}
                    />
                  );
                })}
              </ContextMenu>
            )}

            <div className="media-primary-action">
              {isChatMode && !hideModelPicker && (
                <>
                  <ReasoningSelector
                    provider={chatModel?.provider}
                    model={chatModel?.id}
                    compact={isCompact}
                  />
                  <ModelChip
                    openRef={modelPickerRef}
                    icon={null}
                    label={chatProviderLabel}
                    title={chatProviderLabel}
                    picker={{
                      kind: "language",
                      selected: chatModel,
                      allowedProviders,
                      requireToolSupport,
                      onPick: (model) => onLanguageModelChange?.(model)
                    }}
                  />
                </>
              )}

              {!isChatMode && mediaMode && (
                <MediaCostEstimate
                  mode={mediaMode}
                  requests={batch ?? 1}
                  variations={batch !== undefined ? 1 : undefined}
                />
              )}

              <VoiceInputControl
                voice={voice}
                shortcutHost={composeCardRef}
                disabled={disabled}
              />

              {isBusy && onStop ? (
                <StopGenerationButton onClick={onStop} />
              ) : isChatMode ? (
                <Tooltip title={t("i18n-next54.composer.send")}>
                  <span>
                    <button
                      type="button"
                      className="media-send-btn"
                      onClick={handleSend}
                      disabled={isDisabled || (!canSendChat && !isVoiceActive)}
                      aria-label={t("i18n-next54.composer.send")}
                    >
                      <ArrowUpwardIcon fontSize="small" />
                    </button>
                  </span>
                </Tooltip>
              ) : (
                generateButton
              )}
            </div>
          </div>
        )}

        {!floating && errorBanner}
      </div>
    </div>
  );
};

export default memo(PromptBar);
