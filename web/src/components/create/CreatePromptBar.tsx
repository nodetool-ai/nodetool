/**
 * The Create view's composer: what to make (kind, then mode), what to work
 * from (references), what to say (prompt), and how (the chat composer's own
 * chips, the number of takes and the cost).
 *
 * Model, preset, size and duration are `ModeChips` and the cost is
 * `MediaCostEstimate`, both reading MediaGenerationStore, so the bar offers
 * exactly what the chat composer offers for the same mode. Only the takes and
 * the references tray are the bar's own.
 */
import React, { memo, useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import AppsIcon from "@mui/icons-material/Apps";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import ExtensionOutlinedIcon from "@mui/icons-material/ExtensionOutlined";

import useMediaGenerationStore from "../../stores/MediaGenerationStore";
import type { Asset } from "../../stores/ApiTypes";
import {
  CREATE_BATCH_OPTIONS,
  CREATE_KIND_MODES,
  CREATE_KINDS,
  createDraftOf,
  createKindOf,
  useCreateViewStore,
  type CreateKind,
  type CreateMode,
  type CreateReference
} from "../../stores/CreateViewStore";
import useAssetUpload from "../../serverState/useAssetUpload";
import { useExtensionStatus } from "../../serverState/useExtensionStatus";
import { useNotificationStore } from "../../stores/NotificationStore";
import ModeChips from "../chat/composer/ModeChips";
import { MEDIA_MODES } from "../chat/composer/mediaModes";
import OptionChip from "../chat/composer/OptionChip";
import MediaCostEstimate from "../chat/composer/MediaCostEstimate";
import ModeProviderSetupBanner from "../chat/composer/ModeProviderSetupBanner";
import SelectModelBanner from "../chat/composer/SelectModelBanner";
import { ComposerAttachDialog } from "../chat/composer/ComposerAttachDialog";
import { useModeProviderSetup } from "../chat/composer/useModeProviderSetup";
import { useDragAndDrop } from "../chat/hooks/useDragAndDrop";
import { parseAssetUri } from "../node_types/editing/promptComposer/promptTokens";
import { MentionedEntities } from "../chat/composer/MentionedEntities";
import { joinPromptEntities, splitPromptEntities } from "./createPromptEntities";
import type { ModelPickerHandle } from "../chat/composer/ModelChip";
import type { MediaOption } from "../chat/composer/MediaOptionMenu";
import type { DroppedFile } from "../chat/types/chat.types";
import ErrorBanner from "../support/ErrorBanner";
import {
  AlertBanner,
  BORDER_RADIUS,
  Caption,
  CONTROL,
  EditorButton,
  FlexColumn,
  FlexRow,
  FONT_WEIGHT,
  SPACING,
  TextInput,
  ToggleGroup,
  ToggleOption,
  TYPOGRAPHY
} from "../ui_primitives";
import { isElectron, isLocalhost } from "../../lib/env";
import {
  isChromeExtensionProvider,
  openBrowserExtensionSettings
} from "../../lib/chromeExtensionProvider";
import {
  buildCreateBatch,
  CREATE_INPUT_NEEDS,
  createBlocker,
  createModelFor,
  type CreateBlocker
} from "./createRequest";
import CreateReferences from "./CreateReferences";
import { submitCreateBatch } from "./submitCreateBatch";
import { useCreateModelDefaults } from "./useCreateModelDefaults";

const KIND_ICON_MODE: Record<CreateKind, CreateMode> = {
  image: "image",
  video: "video",
  audio: "audio"
};

const kindIcon = (kind: CreateKind): React.ReactNode =>
  MEDIA_MODES.find((item) => item.id === KIND_ICON_MODE[kind])?.icon;

const assetReference = (asset: Asset): CreateReference => ({
  assetId: asset.id,
  contentType: asset.content_type || "application/octet-stream",
  name: asset.name || asset.id
});

const droppedReference = (file: DroppedFile): CreateReference | null => {
  if (!file.assetUri) {
    return null;
  }
  return {
    assetId: parseAssetUri(file.assetUri).assetId,
    contentType: file.type,
    name: file.name
  };
};

/**
 * The mode an attachment moves a prompt-only mode to: a picture added to
 * Generate image makes an edit, one added to a text video animates it.
 */
const modeForAttachment = (
  mode: CreateMode,
  added: readonly CreateReference[]
): CreateMode | null => {
  if (!added.some((item) => item.contentType.startsWith("image/"))) {
    return null;
  }
  if (mode === "image") {
    return "image_edit";
  }
  if (mode === "video") {
    return "image_to_video";
  }
  return null;
};

interface CreatePromptBarProps {
  promptRef: React.Ref<HTMLTextAreaElement>;
  /** The tab's draft key in CreateViewStore. */
  sessionId: string;
  /** Fields every take of this tab carries: its thread and project. */
  requestTags?: Readonly<Record<string, string>>;
  /** Called with the prompt once a press has sent at least one take. */
  onSent?: (prompt: string) => void;
  /**
   * True when anchored to the bottom over the Home feed: variable trays
   * (banners, references) expand above the mode controls so switching modes
   * never shifts the mode buttons, prompt, or Generate row.
   */
  floating?: boolean;
}

const CreatePromptBar = ({
  promptRef,
  sessionId,
  requestTags,
  onSent,
  floating = false
}: CreatePromptBarProps) => {
  const { t } = useTranslation();
  const mode = useCreateViewStore((s) => createDraftOf(s, sessionId).mode);
  const prompt = useCreateViewStore((s) => createDraftOf(s, sessionId).prompt);
  const batch = useCreateViewStore((s) => createDraftOf(s, sessionId).batch);
  const references = useCreateViewStore((s) => createDraftOf(s, sessionId).references);
  const setModeAction = useCreateViewStore((s) => s.setMode);
  const setMode = useCallback(
    (next: CreateMode) => setModeAction(sessionId, next),
    [setModeAction, sessionId]
  );
  const setKindAction = useCreateViewStore((s) => s.setKind);
  const setKind = useCallback(
    (next: CreateKind) => setKindAction(sessionId, next),
    [setKindAction, sessionId]
  );
  const setPromptAction = useCreateViewStore((s) => s.setPrompt);
  const setPrompt = useCallback(
    (next: string) => setPromptAction(sessionId, next),
    [setPromptAction, sessionId]
  );
  const setBatchAction = useCreateViewStore((s) => s.setBatch);
  const setBatch = useCallback(
    (next: number) => setBatchAction(sessionId, next),
    [setBatchAction, sessionId]
  );
  const addReferencesAction = useCreateViewStore((s) => s.addReferences);
  const addReferences = useCallback(
    (added: readonly CreateReference[]) => addReferencesAction(sessionId, added),
    [addReferencesAction, sessionId]
  );
  const removeReferenceAction = useCreateViewStore((s) => s.removeReference);
  const removeReference = useCallback(
    (assetId: string) => removeReferenceAction(sessionId, assetId),
    [removeReferenceAction, sessionId]
  );
  const selectedProvider = useMediaGenerationStore(
    (s) => createModelFor(mode, s)?.provider ?? null
  );
  const hasModel = useMediaGenerationStore((s) => {
    const model = createModelFor(mode, s);
    return Boolean(model?.id && model.provider);
  });
  const modelPickerRef = useRef<ModelPickerHandle>(null);
  const setup = useModeProviderSetup(mode);
  const needsExtensionCheck =
    (isLocalhost || isElectron) && isChromeExtensionProvider(selectedProvider);
  const { status: extensionStatus, isLoading: extensionLoading } =
    useExtensionStatus(needsExtensionCheck);
  const needsExtension =
    needsExtensionCheck &&
    !extensionLoading &&
    extensionStatus !== undefined &&
    !extensionStatus.connected;
  const uploadAsset = useAssetUpload((s) => s.uploadAsset);
  const addNotification = useNotificationStore((s) => s.addNotification);
  const [submitting, setSubmitting] = useState(false);
  const [uploads, setUploads] = useState(0);
  const [blocker, setBlocker] = useState<CreateBlocker | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [attachOpen, setAttachOpen] = useState(false);
  /** Floating Home bar starts compact and expands on focus, edit, or banners. */
  const [expanded, setExpanded] = useState(false);
  /** The mode an attachment switched away from, so the switch can be undone. */
  const [switchedFrom, setSwitchedFrom] = useState<CreateMode | null>(null);
  const kind = createKindOf(mode);

  useCreateModelDefaults(mode);

  const batchOptions: MediaOption<number>[] = CREATE_BATCH_OPTIONS.map((count) => ({
    id: count,
    label: `${count}`,
    description: t("create_view.takes", { count }),
    icon: <AppsIcon fontSize="small" />
  }));

  const clearMessages = useCallback(() => {
    setBlocker(null);
    setSendError(null);
  }, []);

  const handleKind = useCallback(
    (_event: React.MouseEvent<HTMLElement>, next: CreateKind | null) => {
      if (next) {
        setKind(next);
        setSwitchedFrom(null);
        clearMessages();
      }
    },
    [setKind, clearMessages]
  );

  const handleMode = useCallback(
    (_event: React.MouseEvent<HTMLElement>, next: CreateMode | null) => {
      if (next) {
        setMode(next);
        setSwitchedFrom(null);
        clearMessages();
      }
    },
    [setMode, clearMessages]
  );

  const attach = useCallback(
    (added: readonly CreateReference[]) => {
      if (added.length === 0) {
        return;
      }
      const { mode: current } = createDraftOf(useCreateViewStore.getState(), sessionId);
      addReferences(added);
      clearMessages();
      const next = modeForAttachment(current, added);
      if (next) {
        setMode(next);
        setSwitchedFrom(current);
      }
    },
    [addReferences, clearMessages, sessionId, setMode]
  );

  const undoSwitch = useCallback(() => {
    if (switchedFrom) {
      setMode(switchedFrom);
      setSwitchedFrom(null);
    }
  }, [setMode, switchedFrom]);

  const uploadProjectId = requestTags?.project_id;

  const uploadFiles = useCallback(
    (files: File[]) => {
      for (const file of files) {
        setUploads((count) => count + 1);
        uploadAsset({
          file,
          ...(uploadProjectId && { project_id: uploadProjectId }),
          onCompleted: (asset) => {
            setUploads((count) => Math.max(0, count - 1));
            attach([assetReference(asset)]);
          },
          onFailed: (error) => {
            setUploads((count) => Math.max(0, count - 1));
            addNotification({
              type: "error",
              alert: true,
              content: t("create_view.references.uploadFailed", { name: file.name, reason: error })
            });
          }
        });
      }
    },
    [addNotification, attach, t, uploadAsset, uploadProjectId]
  );

  const handleDroppedAssets = useCallback(
    (files: DroppedFile[]) => {
      attach(files.map(droppedReference).filter((item): item is CreateReference => item !== null));
    },
    [attach]
  );

  const { isDragging, handleDragEnter, handleDragOver, handleDragLeave, handleDrop } =
    useDragAndDrop(uploadFiles, handleDroppedAssets);

  const handleSelectAsset = useCallback(
    (asset: Asset) => attach([assetReference(asset)]),
    [attach]
  );

  // The box shows the person's words. References carried as `entity://`
  // tokens stay in the stored prompt and show as chips under the box.
  const { text: promptText, entityIds: promptEntityIds } = useMemo(
    () => splitPromptEntities(prompt),
    [prompt]
  );

  const handlePrompt = useCallback(
    (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setPrompt(joinPromptEntities(event.target.value, promptEntityIds));
      // A blocker names what was missing, so it clears with the next edit.
      clearMessages();
    },
    [setPrompt, clearMessages, promptEntityIds]
  );

  const setPromptEntities = useCallback(
    (next: string) =>
      setPrompt(joinPromptEntities(promptText, splitPromptEntities(next).entityIds)),
    [setPrompt, promptText]
  );

  const handleGenerate = useCallback(async () => {
    const settings = useMediaGenerationStore.getState();
    const missing = createBlocker(mode, settings, prompt, references);
    setBlocker(missing);
    if (missing === "no-model") {
      modelPickerRef.current?.open();
    }
    if (missing) {
      return;
    }
    setSubmitting(true);
    setSendError(null);
    const text = prompt.trim();
    const requests = buildCreateBatch(mode, settings, text, batch, references).map(
      (request) => ({ ...request, ...requestTags })
    );
    const result = await submitCreateBatch(requests);
    setSubmitting(false);
    if (result.sent.length > 0) {
      onSent?.(text);
    }
    if (result.error) {
      setSendError(
        t("create_view.sendFailed", {
          sent: result.sent.length,
          count: requests.length
        })
      );
    }
  }, [mode, prompt, batch, references, requestTags, onSent, t]);

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        void handleGenerate();
      }
    },
    [handleGenerate]
  );

  const subModes = CREATE_KIND_MODES[kind];
  const inputBlocker =
    blocker === "no-image" || blocker === "no-video" || blocker === "no-reference"
      ? blocker
      : null;
  const hasVariableTray = Boolean(
    (setup.needsSetup && setup.reason) ||
    (!setup.needsSetup && !hasModel) ||
    (!setup.needsSetup && hasModel && needsExtension) ||
    CREATE_INPUT_NEEDS[mode] ||
    references.length > 0 ||
    inputBlocker ||
    switchedFrom ||
    (floating && sendError)
  );
  const canCollapse =
    floating &&
    !promptText.trim() &&
    promptEntityIds.length === 0 &&
    references.length === 0 &&
    !hasVariableTray &&
    !blocker &&
    !sendError &&
    !isDragging &&
    !attachOpen &&
    !submitting;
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
      // Keep the bar expanded while a model or option popover/dialog is open.
      if (
        typeof document !== "undefined" &&
        document.querySelector(".MuiPopover-root, .MuiDialog-root")
      ) {
        return;
      }
      setExpanded(false);
    },
    [floating]
  );

  const generateButton = (
    <EditorButton
      variant="contained"
      color="primary"
      size="large"
      startIcon={<AutoAwesomeIcon />}
      loading={submitting}
      shortcut={["Ctrl", "Enter"]}
      onClick={() => void handleGenerate()}
      // Pill shape with prominent label weight/size above surrounding option chips.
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

  const modeRow = (
    <FlexRow
      gap={SPACING.sm}
      align="center"
      className="create-mode-row"
      sx={(theme) => ({
        minHeight: CONTROL.height.md,
        flexWrap: "nowrap",
        [theme.breakpoints.down("sm")]: {
          flexWrap: "wrap",
          rowGap: SPACING.xs
        }
      })}
    >
      <ToggleGroup
        segmented
        exclusive
        size="small"
        value={kind}
        onChange={handleKind}
        aria-label={t("create_view.kindLabel")}
        sx={{ flexShrink: 0 }}
      >
        {CREATE_KINDS.map((item) => (
          <ToggleOption key={item} value={item} icon={kindIcon(item)}>
            {t(`create_view.kinds.${item}`)}
          </ToggleOption>
        ))}
      </ToggleGroup>
      {subModes.length > 1 && (
        <ToggleGroup
          segmented
          exclusive
          size="small"
          value={mode}
          onChange={handleMode}
          aria-label={t("create_view.modeLabel")}
          // Five video modes can exceed narrow viewports. Labels stay on one
          // line and scroll horizontally instead of wrapping and jumping height.
          sx={(theme) => ({
            minWidth: 0,
            maxWidth: "100%",
            overflowX: "auto",
            scrollbarWidth: "none",
            "&::-webkit-scrollbar": { display: "none" },
            "& > *": { flexShrink: 0, whiteSpace: "nowrap" },
            [theme.breakpoints.down("sm")]: {
              flexBasis: "100%"
            }
          })}
        >
          {subModes.map((item) => (
            <ToggleOption key={item} value={item}>
              {t(`create_view.modes.${item}`)}
            </ToggleOption>
          ))}
        </ToggleGroup>
      )}
    </FlexRow>
  );

  const variableTray = hasVariableTray ? (
    <FlexColumn
      gap={SPACING.sm}
      className="create-variable-tray"
      sx={
        floating
          ? {
              pb: SPACING.sm,
              borderBottom: "1px solid",
              borderColor: "divider"
            }
          : undefined
      }
    >
      {setup.needsSetup && setup.reason && (
        <ModeProviderSetupBanner reason={setup.reason} onConnect={setup.openSetup} />
      )}
      {!setup.needsSetup && !hasModel && (
        <SelectModelBanner
          reason={t(`create_view.blocker.noModel.${mode}`)}
          onSelect={() => modelPickerRef.current?.open()}
        />
      )}
      {!setup.needsSetup && hasModel && needsExtension && (
        <AlertBanner
          severity="warning"
          compact
          icon={<ExtensionOutlinedIcon fontSize="small" />}
          action={
            <EditorButton
              variant="outlined"
              color="inherit"
              size="small"
              onClick={openBrowserExtensionSettings}
            >
              {t("screens4_6.settings.sidebar.items.browserExtension")}
            </EditorButton>
          }
          sx={{ alignItems: "center" }}
        >
          {t("i18n-next7.chromeExtension.notConnected")}
        </AlertBanner>
      )}
      <CreateReferences
        mode={mode}
        references={references}
        uploading={uploads > 0}
        onAdd={() => setAttachOpen(true)}
        onRemove={removeReference}
      />
      {inputBlocker && (
        <Caption color="error">{t(`create_view.blocker.needsInput.${mode}`)}</Caption>
      )}
      {switchedFrom && (
        <FlexRow gap={SPACING.xs} align="center">
          <Caption color="secondary">
            {t("create_view.switched", { mode: t(`create_view.modes.${mode}`) })}
          </Caption>
          <EditorButton
            variant="text"
            color="inherit"
            density="compact"
            onClick={undoSwitch}
          >
            {t("create_view.undoSwitch", { from: t(`create_view.modes.${switchedFrom}`) })}
          </EditorButton>
        </FlexRow>
      )}
      {floating && sendError && (
        <ErrorBanner
          report={{
            source: "operation-failure",
            summary: "Create view could not start a generation",
            errorText: sendError
          }}
          onDismiss={() => setSendError(null)}
        >
          {sendError}
        </ErrorBanner>
      )}
    </FlexColumn>
  ) : null;

  return (
    <FlexColumn
      gap={SPACING.sm}
      className="create-prompt-bar"
      data-compact={isCompactIdle || undefined}
      data-dragging={isDragging || undefined}
      onFocusCapture={handleFocusCapture}
      onBlurCapture={handleBlurCapture}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      sx={{
        px: isCompactIdle ? SPACING.md : SPACING.lg,
        pt: isCompactIdle ? SPACING.sm : SPACING.lg,
        pb: isCompactIdle ? SPACING.sm : floating ? SPACING.md : SPACING.sm,
        // A file held over the bar lands in the references tray.
        bgcolor: isDragging ? "action.hover" : undefined
      }}
    >
      {!isCompactIdle && (
        floating ? (
          <>
            {variableTray}
            {modeRow}
          </>
        ) : (
          <>
            {modeRow}
            {variableTray}
          </>
        )
      )}
      <FlexRow
        gap={SPACING.sm}
        align={isCompactIdle ? "center" : "stretch"}
        sx={{ flexDirection: isCompactIdle ? "row" : "column" }}
      >
        {isCompactIdle && (
          <EditorButton
            variant="outlined"
            color="inherit"
            size="small"
            startIcon={kindIcon(kind)}
            onClick={() => setExpanded(true)}
            aria-expanded={false}
            sx={{
              ...TYPOGRAPHY.sans.label,
              flexShrink: 0,
              height: CONTROL.height.lg,
              borderRadius: BORDER_RADIUS.pill,
              px: SPACING.md
            }}
          >
            {t(`create_view.kinds.${kind}`)}
          </EditorButton>
        )}
        <TextInput
          label={t("create_view.promptLabel")}
          hideLabel
          fullWidth
          size={isCompactIdle ? "small" : undefined}
          multiline
          minRows={isCompactIdle ? 1 : 2}
          maxRows={6}
          value={promptText}
          onChange={handlePrompt}
          onKeyDown={handleKeyDown}
          inputRef={promptRef}
          placeholder={t(`create_view.placeholder.${mode}`)}
          error={blocker === "no-prompt"}
          helperText={blocker === "no-prompt" ? t("create_view.blocker.noPrompt") : undefined}
          sx={
            isCompactIdle
              ? {
                  flex: 1,
                  minWidth: 0,
                  "& .MuiOutlinedInput-root": {
                    minHeight: CONTROL.height.lg,
                    py: SPACING.xs
                  }
                }
              : undefined
          }
        />
        {isCompactIdle && generateButton}
      </FlexRow>
      {/* A reference carried from Home sits in the stored prompt as its
          `entity://` token. The chips name it and remove it. */}
      <MentionedEntities value={prompt} setValue={setPromptEntities} />
      {!isCompactIdle && (
        <FlexRow
          gap={SPACING.xs}
          align="center"
          className="create-settings-row"
          sx={(theme) => ({
            minHeight: CONTROL.height.lg,
            flexWrap: "nowrap",
            // The bar sits on the page, not inside a composer card, so the
            // setting chips draw an outline to read as buttons.
            "& .media-control-chip": { borderColor: "divider" },
            // Keep mode chips on one scrollable strip on desktop so switching
            // between sparse and dense modes never wraps the footer row.
            "& .create-mode-chips": {
              flex: "1 1 auto",
              minWidth: 0,
              flexWrap: "nowrap",
              overflowX: "auto",
              pr: SPACING.lg,
              maskImage: `linear-gradient(to right, currentColor 0%, currentColor calc(100% - ${theme.spacing(SPACING.xl)}), transparent 100%)`,
              scrollbarWidth: "none",
              "&::-webkit-scrollbar": { display: "none" },
              "& > *": { flexShrink: 0 }
            },
            // On a phone wrap the chips cleanly so resolution and aspect ratio
            // (e.g. 16:9) never clip mid-label behind hidden scrollbars.
            [theme.breakpoints.down("sm")]: {
              flexWrap: "wrap",
              rowGap: SPACING.sm,
              "& .create-mode-chips": {
                flex: "1 0 100%",
                flexWrap: "wrap",
                overflowX: "visible",
                pr: 0,
                maskImage: "none",
                rowGap: SPACING.xs,
                "& .media-control-chip": {
                  height: CONTROL.height.sm,
                  px: SPACING.sm
                }
              }
            }
          })}
        >
          <FlexRow gap={SPACING.xs} align="center" className="create-mode-chips">
            <ModeChips mode={mode} openModelPickerRef={modelPickerRef} hideVariations />
          </FlexRow>
          <OptionChip
            menu="option"
            icon={<AppsIcon fontSize="small" />}
            label={t("create_view.takes", { count: batch })}
            header={t("create_view.takesHeader")}
            title={t("create_view.takesHeader")}
            value={batch}
            options={batchOptions}
            onChange={setBatch}
          />
          <FlexRow gap={SPACING.sm} align="center" sx={{ flexShrink: 0, ml: "auto" }}>
            <MediaCostEstimate mode={mode} requests={batch} variations={1} />
            {generateButton}
          </FlexRow>
        </FlexRow>
      )}
      {!floating && sendError && (
        <ErrorBanner
          report={{ source: "operation-failure", summary: "Create view could not start a generation", errorText: sendError }}
          onDismiss={() => setSendError(null)}
        >
          {sendError}
        </ErrorBanner>
      )}
      <ComposerAttachDialog
        open={attachOpen}
        onClose={() => setAttachOpen(false)}
        onSelectAsset={handleSelectAsset}
        onUploadFiles={uploadFiles}
      />
    </FlexColumn>
  );
};

export default memo(CreatePromptBar);
