/** @jsxImportSource @emotion/react */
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
import ArrowUpwardIcon from "@mui/icons-material/ArrowUpward";
import AttachFileOutlinedIcon from "@mui/icons-material/AttachFileOutlined";

import {
  ContextMenu,
  FlexRow,
  ListSubheader,
  LoadingSpinner,
  MenuItemPrimitive,
  StatusDot,
  Text,
  Tooltip,
  SPACING
} from "../../ui_primitives";
import useGlobalChatStore from "../../../stores/GlobalChatStore";
import MediaControlChip from "./MediaControlChip";
import ModelChip, { type ModelPickerHandle } from "./ModelChip";
import ModeProviderSetupBanner from "./ModeProviderSetupBanner";
import SelectModelBanner from "./SelectModelBanner";
import { useModeProviderSetup } from "./useModeProviderSetup";
import type {
  Asset,
  LanguageModel,
  MessageContent,
  PermissionMode
} from "../../../stores/ApiTypes";
import {
  isModelSelected,
  type Entity
} from "@nodetool-ai/protocol";
import type { ChatCommand } from "../types/chat.types";
import {
  assetToUri,
  entityToUri
} from "../../node_types/editing/promptComposer/promptTokens";
import { useTextareaAssetMention } from "./useTextareaAssetMention";
import { useTextareaSkillMention } from "./useTextareaSkillMention";
import { MentionedEntities } from "./MentionedEntities";
import { VoiceInputControl } from "./voice/VoiceInputControl";
import { VoiceRecordingBar } from "./voice/VoiceRecordingBar";
import { useVoiceInput } from "./voice/useVoiceInput";
import { FilePreview } from "./FilePreview";
import {
  ComposerAttachDialog,
  type AttachedDocument
} from "./ComposerAttachDialog";
import { insertPromptReference } from "./insertPromptReference";
import { useFileHandling } from "../hooks/useFileHandling";
import { useDragAndDrop } from "../hooks/useDragAndDrop";
import { useComposerAssetUpload } from "../hooks/useComposerAssetUpload";
import { usePromptHistory } from "../hooks/usePromptHistory";
import { useMessageQueue } from "../../../hooks/useMessageQueue";
import { createMediaComposerStyles } from "./MediaChatComposer.styles";
import { useChatDraftStore } from "../../../stores/ChatDraftStore";
import { StopGenerationButton } from "./StopGenerationButton";
import PermissionSelector from "./PermissionSelector";
import ReasoningSelector from "./ReasoningSelector";
import { useAutoFocusEnabled } from "../../../hooks/useAutoFocusEnabled";
import { useFirstRunLanguageModel } from "../../../hooks/useFirstRunLanguageModel";

/** Textarea growth caps. The mobile one matches the composer stylesheet — on a
 *  phone the keyboard already owns most of the screen. */
const TEXTAREA_MAX_HEIGHT = 220;
const MOBILE_TEXTAREA_MAX_HEIGHT = 140;

/** Below this card width the chip row goes icon-first and stops wrapping, so
 *  the chips stay on one line in a narrow column (the project agent) as well
 *  as on a phone. */
const NARROW_CARD_WIDTH = 520;
/** Only drop the permission-mode chip label at extreme micro-widths so docks
 *  (300–520px) and phones (390px) keep a legible mode label instead of `● ^`. */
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

interface MediaChatComposerProps {
  isLoading: boolean;
  isStreaming: boolean;
  onSendMessage: (
    content: MessageContent[],
    prompt: string
  ) => void | boolean | Promise<void | boolean>;
  /** Thread commands the `/` menu offers next to `/model` and `/mode`. */
  commands?: readonly ChatCommand[];
  onStop?: () => void;
  disabled?: boolean;
  selectedModel?: LanguageModel;
  onModelChange?: (model: LanguageModel) => void;
  allowedProviders?: string[];
  /** Hide non-tool-capable models in the language model picker. */
  requireToolSupport?: boolean;
  /** Focus the prompt textarea on mount. Defaults to true (chat panel). */
  autoFocus?: boolean;
  /** Override the auto-generated textarea placeholder. */
  placeholder?: string;
  /**
   * Hide the language-model chip. The Studio beginner shell pins the assistant
   * to a curated model, so there is nothing to pick.
   */
  hideModelPicker?: boolean;
  /** Thread this composer writes to. A surface that has a prompt in mind — the
   *  new-project quick starters, an "edit and resend" on a sent message — seeds
   *  it through ChatDraftStore; the seed lands in the textarea, unsent. */
  threadId?: string | null;
}

/**
 * Chat composer: a prompt textarea over a chip row with attachments, the
 * permission mode, the reasoning level and the language model, plus Send.
 */
const MediaChatComposer: React.FC<MediaChatComposerProps> = ({
  isLoading,
  isStreaming,
  onSendMessage,
  commands = NO_COMMANDS,
  onStop,
  disabled = false,
  selectedModel,
  onModelChange,
  allowedProviders,
  requireToolSupport,
  autoFocus = true,
  placeholder: placeholderOverride,
  hideModelPicker = false,
  threadId
}) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const styles = useMemo(() => createMediaComposerStyles(theme), [theme]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composeCardRef = useRef<HTMLDivElement>(null);
  const autoFocusEnabled = useAutoFocusEnabled();
  const [prompt, setPrompt] = useState("");
  const promptRef = useRef(prompt);
  promptRef.current = prompt;
  const [cardWidth, setCardWidth] = useState(0);
  const isBusy = isLoading || isStreaming;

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

  // The composer is hosted in columns of very different widths (and inside
  // display:none tabs on mobile), so both chip layout and textarea height
  // follow live container size changes via ResizeObserver.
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

  /** Icon-first chips on one non-wrapping line. */
  const isCompact = isMobile || (cardWidth > 0 && cardWidth < NARROW_CARD_WIDTH);
  const isPermissionCompact =
    cardWidth > 0 && cardWidth < PERMISSION_COMPACT_CARD_WIDTH;
  const shrinksChips =
    !isMobile && cardWidth >= WRAP_CARD_WIDTH && cardWidth < SHRINK_CARD_WIDTH;

  // Language-model selection from the chat store.
  const languageModel = useGlobalChatStore((s) =>
    s.getSelectedModel(threadId ?? s.currentThreadId)
  );
  // A new account has an unsendable placeholder here. Fill it once from the
  // recommended models rather than let the menu's first row decide.
  useFirstRunLanguageModel();
  const permissionMode = useGlobalChatStore((s) =>
    s.getPermissionMode(threadId ?? s.currentThreadId)
  );

  // With no language-model provider configured, surface a setup banner and
  // route the send into the provider-onboarding dialog instead of letting the
  // request fail server-side.
  const providerSetup = useModeProviderSetup("chat");

  // The language model chip. A refused send opens it.
  const modelPickerRef = useRef<ModelPickerHandle>(null);
  const openModelPicker = useCallback(() => {
    modelPickerRef.current?.open();
  }, []);

  // File handling (input images for image-to-image / motion-control later)
  const { droppedFiles, removeFile, getFileContents, addDroppedFiles } =
    useFileHandling();

  // Every local file — picked, dropped, or pasted — goes to the asset library
  // first and rides as an `asset://` reference, so the bytes never enter the
  // message. Inlining them base64-encodes the file into the thread, which the
  // client then resends with every following turn.
  const { uploadFiles, isUploading } = useComposerAssetUpload(addDroppedFiles);

  const { isDragging, handleDragOver, handleDragLeave, handleDrop } =
    useDragAndDrop(uploadFiles, addDroppedFiles);

  // The plus button opens a compact composer menu (attach dialog + approval
  // mode) when model controls are enabled, or the attach dialog directly when
  // hidden in Studio.
  const [attachMenuAnchor, setAttachMenuAnchor] = useState<HTMLElement | null>(
    null
  );
  const [attachDialogOpen, setAttachDialogOpen] = useState(false);
  const openAttachDialog = useCallback(() => setAttachDialogOpen(true), []);
  const handlePlusClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      if (hideModelPicker) {
        openAttachDialog();
        return;
      }
      setAttachMenuAnchor(event.currentTarget);
    },
    [hideModelPicker, openAttachDialog]
  );
  const closeAttachMenu = useCallback(() => setAttachMenuAnchor(null), []);
  // The dialog does not hand focus back to the plus button: closing it, with
  // or without a pick, returns the user to the prompt they were writing.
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

  // Typing `@` opens the asset picker; a picked asset is attached as an
  // `asset://` reference (like a drag from the asset library) rather than
  // inlined into the prompt text.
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

  /** Caret to restore once an inserted reference has rendered. */
  const insertCaretPending = useRef<number | null>(null);

  // Entities and documents are part of the sentence, so they go into the text
  // at the caret: an entity as its `entity://<id>` token (as the `@` picker
  // writes it), a document as a `[Name](<kind>://<id>)` resource link.
  const insertReference = useCallback(
    (reference: string) => {
      const caret = textareaRef.current?.selectionStart ?? prompt.length;
      const next = insertPromptReference(prompt, caret, reference);
      insertCaretPending.current = next.caret;
      setPrompt(next.value);
    },
    [prompt]
  );

  const handleSelectEntity = useCallback(
    (entity: Entity) => insertReference(entityToUri(entity)),
    [insertReference]
  );

  const handleSelectDocument = useCallback(
    (document: AttachedDocument) =>
      insertReference(`[${document.name.replace(/[[\]]/g, "")}](${document.uri})`),
    [insertReference]
  );

  const { mentionMenu, handleKeyDown: handleMentionKeyDown } =
    useTextareaAssetMention({
      textareaRef,
      value: prompt,
      setValue: setPrompt,
      onSelectAsset: handleSelectAsset,
      includeEntities: true
    });
  const currentThreadId = useGlobalChatStore((s) => s.currentThreadId);
  const setPermissionMode = useGlobalChatStore(
    (state) => state.setPermissionMode
  );
  // The model chip and the permission chip are hidden together, and a command
  // must not reach a control the surface does not show.
  const slashCommands = useMemo((): ChatCommand[] => {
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
          setPermissionMode(threadId ?? currentThreadId, next);
        },
        whileBusy: true
      });
    }
    return [...own, ...commands];
  }, [
    hideModelPicker,
    commands,
    openModelPicker,
    permissionMode,
    setPermissionMode,
    threadId,
    currentThreadId,
    t
  ]);
  const {
    skillMenu,
    handleKeyDown: handleSkillKeyDown,
    isOpen: isSkillMenuOpen,
    menuId: skillMenuId
  } = useTextareaSkillMention({
    textareaRef,
    value: prompt,
    setValue: setPrompt,
    commands: slashCommands
  });

  const {
    record: recordHistory,
    handleKeyDown: handleHistoryKeyDown,
    resetNavigation: resetHistoryNavigation
  } = usePromptHistory({ value: prompt, setValue: setPrompt, textareaRef });

  /** Set when a seed lands, so the caret follows it once React has rendered
   *  the new text — reading `el.value` any earlier gives the old prompt. */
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
    // The user just tapped something that means "type this", so focus here
    // regardless of `autoFocusEnabled`.
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [prompt, placeholderOverride, adjustHeight]);

  // Skipped on touch, where the virtual keyboard would cover the composer.
  useEffect(() => {
    if (autoFocus && autoFocusEnabled) {
      textareaRef.current?.focus();
    }
  }, [autoFocus, autoFocusEnabled]);

  // A seed parked for this thread lands in the box, whether it was parked
  // before the composer mounted or while it sits open. An empty box takes the
  // seed as-is; a half-written prompt keeps what the user typed and gets the
  // seed on the next line.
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
    setPrompt((current) => (current ? `${current}\n${draft}` : draft));
    seedCaretPending.current = true;
  }, [pendingDraft, threadId, takeDraft]);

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
    addDroppedFiles(files);
  }, [addDroppedFiles, pendingAttachments, takeAttachments, threadId]);

  const { queuedMessage, sendMessage, cancelQueued, sendQueuedNow } =
    useMessageQueue({
      isLoading,
      isStreaming,
      onSendMessage: (content, promptText) => onSendMessage(content, promptText),
      onStop,
      textareaRef
    });

  const placeholder = useMemo(() => {
    if (placeholderOverride) {
      return placeholderOverride;
    }
    if (permissionMode === "plan") {
      return isMobile
        ? t("i18n-next54.composer.placeholder.planShort")
        : t("i18n-next54.composer.placeholder.plan");
    }
    return isMobile
      ? t("i18n-next54.composer.placeholder.messageShort")
      : t("i18n-next54.composer.placeholder.message");
  }, [isMobile, placeholderOverride, permissionMode, t]);

  const chatModel = selectedModel ?? languageModel;

  // A send with no model picked can only fail on the server, so the composer
  // refuses it and opens the picker instead.
  const needsModel = !isModelSelected(chatModel);

  // A file still uploading is not in `droppedFiles` yet, so sending now would
  // leave it out of this message and attach it to the next one.
  const canGenerate =
    !isUploading && (prompt.trim().length > 0 || droppedFiles.length > 0);

  // `draft` is the composer text the send replaces. It differs from `text`
  // when dictation appends a transcript to what was typed.
  const submitPrompt = useCallback(
    async (text: string, draft: string = text) => {
      if (
        isUploading ||
        (text.trim().length === 0 && droppedFiles.length === 0)
      ) {
        return;
      }
      // A command runs instead of being sent. One that changes the thread
      // waits for the running turn rather than being queued behind it.
      const parsed = droppedFiles.length === 0 ? parseCommand(text) : null;
      const command = parsed
        ? slashCommands.find((item) => item.name === parsed.name)
        : undefined;
      if (parsed && command) {
        if (!command.whileBusy && (isLoading || isStreaming)) {
          return;
        }
        recordHistory(text);
        setPrompt((current) => (current === draft ? "" : current));
        const replacement = await command.run(parsed.argument);
        if (typeof replacement === "string") {
          setPrompt(replacement);
          textareaRef.current?.focus();
        }
        return;
      }
      // No configured provider can serve chat — sending would only fail on
      // the server. Keep the prompt and guide the user through provider setup.
      if (providerSetup.needsSetup) {
        providerSetup.openSetup();
        return;
      }
      // No language model is picked. The server rejects such a turn, so keep
      // the prompt and open the picker instead of sending.
      if (needsModel) {
        openModelPicker();
        return;
      }
      const content: MessageContent[] = [];
      if (text.trim().length > 0) {
        content.push({ type: "text", text });
      }
      const fileContents = getFileContents();
      const fullContent = [...content, ...fileContents];
      // Only clear the input when the message was actually sent or queued; a
      // dropped message (one already queued) keeps its text and attachments.
      if (await sendMessage(fullContent, text)) {
        recordHistory(text);
        setPrompt((current) => current === draft ? "" : current);
        droppedFiles.forEach((file) => removeFile(file.id));
      }
    },
    [
      isUploading,
      droppedFiles,
      getFileContents,
      sendMessage,
      removeFile,
      recordHistory,
      providerSetup,
      needsModel,
      openModelPicker,
      slashCommands,
      isLoading,
      isStreaming
    ]
  );

  const handleVoiceTranscript = useCallback((transcript: string) => {
    // Draft-first dictation: append cleanly to the composer textarea and focus
    // it for review/editing instead of auto-sending.
    setPrompt((current) => appendVoiceTranscript(current, transcript));
    seedCaretPending.current = true;
  }, []);

  const handleVoiceSubmit = useCallback(
    (transcript: string) => {
      const currentPrompt = promptRef.current;
      const text = appendVoiceTranscript(currentPrompt, transcript);
      if (isUploading) {
        setPrompt(text);
        seedCaretPending.current = true;
        return;
      }
      setPrompt(text);
      void submitPrompt(text, text);
    },
    [isUploading, submitPrompt]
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
    submitPrompt(prompt);
  }, [disabled, prompt, submitPrompt, voice]);

  const handlePaste = useCallback(
    (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const items = e.clipboardData?.items;
      if (!items) return;

      const imageFiles: File[] = [];
      for (const item of Array.from(items)) {
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) imageFiles.push(file);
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
      // Ignore the Enter that confirms an IME composition candidate — it fires
      // keydown with isComposing/keyCode 229 and must neither send nor select a
      // mention. Guard before the mention handler and the send logic.
      if (
        e.key === "Enter" &&
        (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229)
      ) {
        return;
      }
      // Let the asset-mention picker consume nav / select / dismiss keys first.
      if (handleMentionKeyDown(e)) {
        return;
      }
      // Then let the skill picker consume its navigation and selection keys.
      if (handleSkillKeyDown(e)) {
        return;
      }
      // With no menu open to dismiss, Escape stops the reply in flight — the
      // keyboard path to the Stop button the composer is already showing.
      if (e.key === "Escape" && isBusy && onStop) {
        e.preventDefault();
        onStop();
        return;
      }
      // Then history navigation (ArrowUp/ArrowDown) when the picker is closed.
      if (handleHistoryKeyDown(e)) {
        return;
      }
      if (e.key === "Enter") {
        // Read modifiers from the event, not the global KeyPressedStore, which
        // is stale when the textarea was click-focused with a modifier held.
        if (e.shiftKey) {
          return;
        }
        if (!e.metaKey && !e.altKey) {
          e.preventDefault();
          handleSend();
        }
      }
    },
    [
      handleMentionKeyDown,
      handleSkillKeyDown,
      handleHistoryKeyDown,
      handleSend,
      isBusy,
      onStop
    ]
  );

  const chatProviderLabel = useMemo(() => {
    if (!isModelSelected(chatModel)) return t("i18n-next54.composer.selectModel");
    return chatModel.name || chatModel.id;
  }, [chatModel, t]);

  const isDisabled = disabled || isBusy;

  const removeCallbacks = useMemo(
    () => new Map(droppedFiles.map((f) => [f.id, () => removeFile(f.id)])),
    [droppedFiles, removeFile]
  );

  return (
    <div css={styles} className="media-chat-composer">
      <div
        ref={composeCardRef}
        className={`media-compose-card${isDragging ? " dragging" : ""}`}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {droppedFiles.length > 0 && (
          <div className="media-file-preview-row">
            {droppedFiles.map((file) => (
              <FilePreview
                key={file.id}
                file={file}
                onRemove={removeCallbacks.get(file.id)!}
              />
            ))}
          </div>
        )}

        <MentionedEntities value={prompt} setValue={setPrompt} />

        <textarea
          ref={textareaRef}
          className="media-compose-input"
          aria-label={t("i18n-next54.composer.messagePrompt")}
          aria-expanded={isSkillMenuOpen}
          aria-controls={isSkillMenuOpen ? skillMenuId : undefined}
          value={prompt}
          onChange={(e) => {
            resetHistoryNavigation();
            setPrompt(e.target.value);
          }}
          onInput={adjustHeight}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          placeholder={placeholder}
          rows={1}
          spellCheck={false}
          autoComplete="off"
        />
        {mentionMenu}
        <ComposerAttachDialog
          open={attachDialogOpen}
          onClose={closeAttachDialog}
          onSelectAsset={handleSelectAsset}
          onSelectEntity={handleSelectEntity}
          onSelectDocument={handleSelectDocument}
          onUploadFiles={uploadFiles}
        />
        {skillMenu}

        {isVoiceActive && (
          <VoiceRecordingBar
            levelsRef={voice.levelsRef}
            durationMs={voice.durationMs}
            isTranscribing={voice.phase === "transcribing"}
            pendingSend={voice.pendingSend}
            onCancel={handleVoiceCancel}
          />
        )}

        {providerSetup.needsSetup && providerSetup.reason && (
          <ModeProviderSetupBanner
            reason={providerSetup.reason}
            onConnect={providerSetup.openSetup}
          />
        )}

        {!providerSetup.needsSetup && needsModel && (
          <SelectModelBanner
              reason={t("i18n-next54.composer.pickModel", {
                kind: "language",
                // The button label is capitalized; mid-sentence it is not.
                action: t("i18n-next54.composer.send").toLocaleLowerCase()
              })}
            onSelect={openModelPicker}
          />
        )}

        {queuedMessage && (
          <FlexRow
            gap={SPACING.micro}
            align="center"
            sx={{ px: SPACING.xs, color: "text.secondary" }}
          >
            <Text size="small" color="secondary">
              {t("i18n-next54.composer.messageQueued", { prompt: queuedMessage.prompt.slice(0, 60) })}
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

        <div
          className={`media-chip-row${isCompact ? " narrow" : ""}${shrinksChips ? " shrink" : ""}`}
        >
          {/* Chip cluster: + menu (attach + approval mode), plus inline
              permission pill only when switched away from default ("ask"). */}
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

            {!hideModelPicker && permissionMode !== "default" && (
              <PermissionSelector
                threadId={threadId}
                compact={isPermissionCompact}
              />
            )}
          </div>

          {!hideModelPicker && (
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
                      setPermissionMode(threadId ?? currentThreadId, option.id);
                      closeAttachMenu();
                    }}
                  />
                );
              })}
            </ContextMenu>
          )}

          {/* Send, or Stop while a run is in flight. Send stays visible while
              the prompt is empty so the composer always shows where the
              message goes. */}
          <div className="media-primary-action">
            {/* As in Claude, the chat model sits beside Send, the button
                that uses it. */}
            {!hideModelPicker && (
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
                    onPick: (model) => onModelChange?.(model)
                  }}
                />
              </>
            )}
            <VoiceInputControl
              voice={voice}
              shortcutHost={composeCardRef}
              disabled={disabled}
            />
            {isBusy ? (
              onStop && <StopGenerationButton onClick={onStop} />
            ) : (
              <Tooltip title={t("i18n-next54.composer.send")}>
                <span>
                  <button
                    type="button"
                    className="media-send-btn"
                    onClick={handleSend}
                    disabled={isDisabled || (!canGenerate && !isVoiceActive)}
                    aria-label={t("i18n-next54.composer.send")}
                  >
                    <ArrowUpwardIcon fontSize="small" />
                  </button>
                </span>
              </Tooltip>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default memo(MediaChatComposer);
