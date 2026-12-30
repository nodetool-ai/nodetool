/** @jsxImportSource @emotion/react */
/**
 * Studio Make (`/studio`): a one-screen conversational shell for making
 * pictures and video.
 *
 * Start state: one 720px column with a prompt composer, picture attachments,
 * generation presets, and four example prompts. Submitting opens an inline
 * thread:
 * - Picture prompts launch a real 4-up `generate_media` batch on the curated
 *   Studio still model (with any selected presets) and render live results in
 *   `StudioImagesCard`.
 * - Video prompts infer a format from `VIDEO_FORMATS` (defaulting to a 30s
 *   spot without interrupting), create a real Storyboard document stamped with
 *   the curated Studio models and selected presets, direct its screenplay once
 *   server sync settles, and render `StudioPlanCard`.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import type { Preset } from "@nodetool-ai/presets";
import AddOutlinedIcon from "@mui/icons-material/AddOutlined";
import ArrowUpwardRoundedIcon from "@mui/icons-material/ArrowUpwardRounded";
import AttachFileRoundedIcon from "@mui/icons-material/AttachFileRounded";
import AutoAwesomeRoundedIcon from "@mui/icons-material/AutoAwesomeRounded";
import CloseOutlinedIcon from "@mui/icons-material/CloseOutlined";
import RecordVoiceOverRoundedIcon from "@mui/icons-material/RecordVoiceOverRounded";
import TheatersRoundedIcon from "@mui/icons-material/TheatersRounded";
import {
  AlertBanner,
  BORDER_RADIUS,
  Box,
  Chip,
  Dialog,
  EditorButton,
  FlexColumn,
  FlexRow,
  MOTION,
  PresetPicker,
  SPACING,
  Text,
  ThinkingIndicator,
  ToolbarIconButton,
  Tooltip
} from "../components/ui_primitives";
import ReportBugButton from "../components/support/ReportBugButton";
import { VIDEO_FORMATS, videoFormatById } from "../components/setup/video/formats";
import { buildCreateBatch } from "../components/create/createRequest";
import { submitCreateBatch } from "../components/create/submitCreateBatch";
import { MEDIA_PRESETS, presetCatalog } from "../lib/presets/catalog";
import { presetText } from "../utils/presetText";
import useMediaGenerationStore from "../stores/MediaGenerationStore";
import { useAssetUpload } from "../serverState/useAssetUpload";
import { useStoryboardStore } from "../editor_host/storyboard/StoryboardStore";
import { useCreateStoryboard } from "../editor_host/storyboard/useStoryboards";
import { useDirectScreenplay } from "../editor_host/storyboard/useDirectScreenplay";
import { useAssembleTimeline } from "../editor_host/storyboard/useAssembleTimeline";
import { useCreateScript } from "../editor_host/script/useScripts";
import { creationProjectId } from "../stores/WorkspaceTabsStore";
import StudioShell from "./StudioShell";
import StudioPlanCard from "./StudioPlanCard";
import StudioImagesCard from "./StudioImagesCard";
import {
  useStudioMakeStore,
  type StudioDraftAttachment,
  type StudioThreadEntry
} from "./StudioMakeStore";
import {
  STUDIO_CLIP_MODEL,
  STUDIO_DIRECTOR_MODEL,
  STUDIO_STILL_MODEL
} from "./curatedModels";
import {
  inferDurationSeconds,
  inferShotCount,
  inferVideoFormat,
  isVideoPrompt,
  STUDIO_MAKE_EXAMPLES,
  STUDIO_STYLES,
  titleFromPrompt,
  type StudioAspect
} from "./studioMakeUtils";

type DraftAttachment = StudioDraftAttachment;
type ThreadEntry = StudioThreadEntry;

interface UploadedAttachment {
  assetId: string;
  name: string;
}

const uploadFileAsset = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    useAssetUpload.getState().uploadAsset({
      file,
      onCompleted: (asset) => resolve(asset.id),
      onFailed: (error) => reject(new Error(error))
    });
  });

async function uploadDraftAttachments(
  items: readonly DraftAttachment[]
): Promise<UploadedAttachment[]> {
  const uploaded: UploadedAttachment[] = [];
  for (const item of items) {
    if (item.assetId) {
      uploaded.push({ assetId: item.assetId, name: item.name });
    } else if (item.file) {
      const assetId = await uploadFileAsset(item.file);
      uploaded.push({ assetId, name: item.name });
    }
  }
  return uploaded;
}

interface LocationState {
  attachImage?: {
    name: string;
    previewUrl: string;
    assetId?: string;
    autoAnimate?: boolean;
  };
}

let entryCounter = 0;
const nextEntryId = (prefix: string) => `${prefix}-${++entryCounter}`;

const StudioHome = () => {
  const { t } = useTranslation();
  const theme = useTheme();
  const navigate = useNavigate();
  const location = useLocation();

  const createStoryboard = useCreateStoryboard();
  const createScript = useCreateScript();
  const { direct, directing, error: directError } = useDirectScreenplay();
  const { assemble, assembling } = useAssembleTimeline();

  const conversation = useStudioMakeStore((state) => state.conversation);
  const setConversation = useStudioMakeStore((state) => state.setConversation);
  const draft = useStudioMakeStore((state) => state.draft);
  const setDraft = useStudioMakeStore((state) => state.setDraft);
  const attachments = useStudioMakeStore((state) => state.attachments);
  const setAttachments = useStudioMakeStore((state) => state.setAttachments);
  const presetIds = useStudioMakeStore((state) => state.presetIds);
  const setPresetIds = useStudioMakeStore((state) => state.setPresetIds);
  const pickedExample = useStudioMakeStore((state) => state.pickedExample);
  const setPickedExample = useStudioMakeStore(
    (state) => state.setPickedExample
  );
  const resetMakeStore = useStudioMakeStore((state) => state.reset);

  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [blankBusy, setBlankBusy] = useState<"storyboard" | "script" | null>(
    null
  );

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const promptRef = useRef<HTMLTextAreaElement | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);

  const selectedPresets = useMemo(
    () =>
      presetIds
        .map((id) => presetCatalog.getPreset(id))
        .filter((preset): preset is Preset => preset !== undefined),
    [presetIds]
  );

  const presetLabelById = useCallback(
    (id: string): string => {
      const preset = presetCatalog.getPreset(id);
      return preset ? presetText(t, preset).name : id;
    },
    [t]
  );

  // Auto-grow the prompt textarea cleanly up to 180px as draft changes.
  const inThread = Boolean(conversation);
  useEffect(() => {
    const el = promptRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [draft, inThread]);

  // Keep the latest thread entry in view as items land.
  useEffect(() => {
    if (conversation) {
      threadEndRef.current?.scrollIntoView?.({ behavior: "smooth" });
    }
  }, [conversation?.entries.length]);

  const appendEntries = useCallback(
    (entries: ThreadEntry[]) => {
      setConversation((prev) =>
        prev ? { ...prev, entries: [...prev.entries, ...entries] } : prev
      );
    },
    [setConversation]
  );

  const launchImageBatch = useCallback(
    async (
      prompt: string,
      title: string,
      uploadedAssets: readonly UploadedAttachment[] = [],
      activePresetIds: readonly string[] = []
    ) => {
      setBusy(true);
      setStartError(null);
      try {
        const baseSettings = useMediaGenerationStore.getState();
        const presetStack = [...activePresetIds];
        const studioSettings = {
          ...baseSettings,
          image: {
            ...baseSettings.image,
            model: STUDIO_STILL_MODEL
          },
          imageEdit: {
            ...baseSettings.imageEdit,
            model: STUDIO_STILL_MODEL
          },
          presetIds: {
            ...baseSettings.presetIds,
            image: presetStack,
            image_edit: presetStack
          }
        };
        const references = uploadedAssets.map((item) => ({
          assetId: item.assetId,
          contentType: "image/png",
          name: item.name
        }));
        const mode = references.length > 0 ? "image_edit" : "image";
        const effectivePrompt =
          prompt.trim() || "Create refined variations of the attached pictures.";
        const requests = buildCreateBatch(
          mode,
          studioSettings,
          effectivePrompt,
          4,
          references
        );
        const result = await submitCreateBatch(requests);
        const ids =
          result.sent.length > 0
            ? result.sent
            : Array.from({ length: 4 }, (_, i) => nextEntryId(`failed-${i}`));
        appendEntries([
          {
            id: nextEntryId("images"),
            kind: "images",
            title,
            prompt: effectivePrompt,
            requestIds: ids,
            submitError: result.error ? result.error.message : null,
            presetIds: presetStack
          }
        ]);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        setStartError(msg);
      } finally {
        setBusy(false);
      }
    },
    [appendEntries]
  );

  const launchVideoPlan = useCallback(
    async (
      prompt: string,
      title: string,
      formatId: string,
      attachmentsToUpload: readonly DraftAttachment[],
      activePresetIds: readonly string[] = []
    ) => {
      const format = videoFormatById(formatId) ?? VIDEO_FORMATS[1];
      const shotCount = inferShotCount(
        prompt,
        format.id,
        attachmentsToUpload.length
      );
      const durationSec = inferDurationSeconds(
        prompt,
        format.id,
        attachmentsToUpload.length
      );

      setBusy(true);
      setStartError(null);
      try {
        const uploadedAssets = await uploadDraftAttachments(attachmentsToUpload);
        const effectivePrompt =
          prompt.trim() ||
          "Animate the attached pictures into a smooth video sequence.";
        const perShotSec =
          uploadedAssets.length > 0
            ? Math.max(2, Math.round(durationSec / uploadedAssets.length))
            : Math.max(2, Math.round(durationSec / Math.max(1, shotCount)));

        const seededShots = uploadedAssets.map((asset, index) => ({
          type: "shot" as const,
          id: `shot-${index + 1}`,
          index,
          action: `${effectivePrompt} (Picture ${index + 1}: ${asset.name})`,
          duration: perShotSec,
          status: "keyframe_ready" as const,
          keyframe: { type: "image" as const, asset_id: asset.assetId }
        }));

        const created = await createStoryboard.mutateAsync({
          name: title,
          projectId: creationProjectId(),
          document: {
            screenplay: null,
            shots: seededShots,
            brief: effectivePrompt,
            style: STUDIO_STYLES[0].promptCue,
            entityIds: [],
            aspectRatio: format.aspectRatio,
            setupStage: "done",
            genre: format.title,
            look_preset_ids: [...activePresetIds],
            directorModel: { ...STUDIO_DIRECTOR_MODEL },
            imageModel: { ...STUDIO_STILL_MODEL },
            videoModel: { ...STUDIO_CLIP_MODEL }
          }
        });

        appendEntries([
          {
            id: nextEntryId("plan"),
            kind: "plan",
            boardId: created.id,
            title,
            prompt: effectivePrompt,
            formatId: format.id,
            expectedShotCount:
              seededShots.length > 0 ? seededShots.length : shotCount,
            durationSec,
            autoDirectShotCount:
              seededShots.length > 0 ? undefined : shotCount
          }
        ]);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        setStartError(msg);
      } finally {
        setBusy(false);
      }
    },
    [appendEntries, createStoryboard]
  );

  // Accept an uploaded picture handed over from Library ("Use in Make" / "Animate").
  useEffect(() => {
    const state = location.state as LocationState | null;
    if (!state?.attachImage) return;
    const { name, previewUrl, assetId, autoAnimate } = state.attachImage;
    const attachment: DraftAttachment = {
      id: nextEntryId("att"),
      name,
      previewUrl,
      assetId
    };
    navigate("/studio", { replace: true, state: null });
    if (autoAnimate && assetId) {
      const prompt = `Animate ${name} with slow cinematic camera movement`;
      const title =
        titleFromPrompt(name.replace(/\.[^.]+$/, "")) || "Animated clip";
      setAttachments([]);
      setDraft("");
      setConversation({
        title,
        entries: [
          {
            id: nextEntryId("me"),
            kind: "me",
            text: prompt,
            attachments: [attachment],
            presetIds: [...presetIds]
          }
        ]
      });
      void launchVideoPlan(prompt, title, "slideshow", [attachment], presetIds);
      return;
    }
    setConversation(null);
    setAttachments([attachment]);
    promptRef.current?.focus();
  }, [
    launchVideoPlan,
    location.state,
    navigate,
    presetIds,
    setAttachments,
    setConversation,
    setDraft
  ]);

  const handleReplanFormat = useCallback(
    (boardId: string, nextFormatId: string) => {
      const format = videoFormatById(nextFormatId);
      if (!format) return;
      const shotCount = Math.min(8, format.beatCount);
      const durationSec = Math.round(format.durationMs / 1000);
      const store = useStoryboardStore.getState();
      store.setAspectRatio(boardId, format.aspectRatio);

      setConversation((prev) =>
        prev
          ? {
              ...prev,
              entries: [
                ...prev.entries.map((entry) =>
                  entry.kind === "plan" && entry.boardId === boardId
                    ? {
                        ...entry,
                        formatId: format.id,
                        expectedShotCount: shotCount,
                        durationSec
                      }
                    : entry
                ),
                {
                  id: nextEntryId("note"),
                  kind: "note",
                  text: `Re-planned as a ${format.title}: ${shotCount} shots, ${durationSec} s, ${format.aspectRatio}.`
                }
              ]
            }
          : prev
      );
      void direct(boardId, shotCount).catch(() => undefined);
    },
    [direct, setConversation]
  );

  const handleApplyLook = useCallback(
    (boardId: string, aspectRatio: StudioAspect, styleId: string) => {
      const styleOption =
        STUDIO_STYLES.find((s) => s.id === styleId) ?? STUDIO_STYLES[0];
      const store = useStoryboardStore.getState();
      store.setAspectRatio(boardId, aspectRatio);
      store.setStyle(boardId, styleOption.promptCue);
      appendEntries([
        {
          id: nextEntryId("note"),
          kind: "note",
          text: `Updated look to ${aspectRatio}, ${styleOption.name}. Open the storyboard to regenerate shots with the new style.`
        }
      ]);
    },
    [appendEntries]
  );

  const handleAssembleTimeline = useCallback(
    (boardId: string) => {
      void assemble(boardId)
        .then((result) => {
          navigate(`/studio/timeline/${result.sequenceId}`);
        })
        .catch((error: unknown) => {
          setStartError(
            error instanceof Error ? error.message : String(error)
          );
        });
    },
    [assemble, navigate]
  );

  const handleSend = useCallback(async () => {
    const text = draft.trim();
    if ((!text && attachments.length === 0) || busy) return;

    const currentAttachments = attachments;
    const currentPresets = [...presetIds];
    setDraft("");
    setAttachments([]);
    setPickedExample(null);
    setStartError(null);

    const userEntry: ThreadEntry = {
      id: nextEntryId("me"),
      kind: "me",
      text,
      attachments: currentAttachments,
      presetIds: currentPresets.length > 0 ? currentPresets : undefined
    };

    // Continuing an active conversation.
    if (conversation) {
      appendEntries([userEntry]);

      const lastPlan = [...conversation.entries]
        .reverse()
        .find((e): e is Extract<ThreadEntry, { kind: "plan" }> => e.kind === "plan");
      if (lastPlan) {
        const inferred = inferVideoFormat(text, 0);
        if (inferred) {
          handleReplanFormat(lastPlan.boardId, inferred.id);
          return;
        }
        const store = useStoryboardStore.getState();
        const currentBrief =
          store.boards[lastPlan.boardId]?.brief?.trim() || lastPlan.prompt;
        const updatedBrief = `${currentBrief}\n\nChange: ${text}`;
        store.setBrief(lastPlan.boardId, updatedBrief);
        if (currentPresets.length > 0) {
          store.setLookPresetIds(lastPlan.boardId, currentPresets);
        }
        appendEntries([
          {
            id: nextEntryId("note"),
            kind: "note",
            text: "Updated the brief and re-directing the shots."
          }
        ]);
        void direct(lastPlan.boardId, lastPlan.expectedShotCount).catch(
          () => undefined
        );
        return;
      }

      const lastImages = [...conversation.entries]
        .reverse()
        .find(
          (e): e is Extract<ThreadEntry, { kind: "images" }> =>
            e.kind === "images"
        );
      if (lastImages) {
        const uploadedAssets = await uploadDraftAttachments(currentAttachments);
        const mergedPresets =
          currentPresets.length > 0
            ? currentPresets
            : (lastImages.presetIds ?? []);
        await launchImageBatch(
          `${lastImages.prompt}. ${text}`,
          conversation.title,
          uploadedAssets,
          mergedPresets
        );
        return;
      }
    }

    // Starting a new conversation.
    const title = titleFromPrompt(text || "Pictures");
    const wantsVideo =
      isVideoPrompt(text) || currentAttachments.length > 0;

    if (wantsVideo) {
      const inferred = inferVideoFormat(text, currentAttachments.length);
      const format =
        videoFormatById(inferred?.id ?? "spot-30") ?? VIDEO_FORMATS[1];
      const initialEntries: ThreadEntry[] = inferred
        ? [
            userEntry,
            {
              id: nextEntryId("note"),
              kind: "note",
              text: `I picked the ${format.title} format because ${inferred.why}. You can change it under Story on the card.`
            }
          ]
        : [userEntry];
      setConversation({ title, entries: initialEntries });
      await launchVideoPlan(
        text,
        title,
        format.id,
        currentAttachments,
        currentPresets
      );
      return;
    }

    setConversation({ title, entries: [userEntry] });
    const uploadedAssets = await uploadDraftAttachments(currentAttachments);
    await launchImageBatch(text, title, uploadedAssets, currentPresets);
  }, [
    appendEntries,
    attachments,
    busy,
    conversation,
    direct,
    draft,
    handleReplanFormat,
    launchImageBatch,
    launchVideoPlan,
    presetIds,
    setAttachments,
    setConversation,
    setDraft,
    setPickedExample
  ]);

  const addImageFiles = useCallback(
    (files: readonly File[]) => {
      const imageFiles = files.filter((f) => f.type.startsWith("image/"));
      if (imageFiles.length === 0) return;
      setAttachments((prev) => [
        ...prev,
        ...imageFiles.map((file) => ({
          id: nextEntryId("att"),
          name: file.name || "pasted-image.png",
          previewUrl: URL.createObjectURL(file),
          file
        }))
      ]);
    },
    [setAttachments]
  );

  const handleFilePick = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      addImageFiles(Array.from(event.target.files ?? []));
      event.target.value = "";
    },
    [addImageFiles]
  );

  const handlePaste = useCallback(
    (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const items = Array.from(event.clipboardData?.items ?? []);
      const files = items
        .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
        .map((item) => item.getAsFile())
        .filter((file): file is File => file !== null);
      if (files.length > 0) {
        addImageFiles(files);
      }
    },
    [addImageFiles]
  );

  const handleRemoveAttachment = useCallback(
    (att: DraftAttachment) => {
      if (att.previewUrl.startsWith("blob:")) {
        URL.revokeObjectURL(att.previewUrl);
      }
      setAttachments((prev) => prev.filter((a) => a.id !== att.id));
    },
    [setAttachments]
  );

  const handleStartBlankStoryboard = useCallback(() => {
    if (blankBusy) return;
    setBlankBusy("storyboard");
    setStartError(null);
    void createStoryboard
      .mutateAsync({
        name: t("screen_remaining.studio.untitledStoryboard"),
        projectId: creationProjectId()
      })
      .then((created) => navigate(`/studio/storyboard/${created.id}`))
      .catch((error: unknown) => {
        setStartError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => setBlankBusy(null));
  }, [blankBusy, createStoryboard, navigate, t]);

  const handleStartBlankScript = useCallback(() => {
    if (blankBusy) return;
    setBlankBusy("script");
    setStartError(null);
    void createScript
      .mutateAsync({
        name: t("screen_remaining.studio.untitledScript"),
        projectId: creationProjectId()
      })
      .then((created) => navigate(`/studio/script/${created.id}`))
      .catch((error: unknown) => {
        setStartError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => setBlankBusy(null));
  }, [blankBusy, createScript, navigate, t]);

  const handleReset = useCallback(() => {
    resetMakeStore();
    setStartError(null);
    setTimeout(() => promptRef.current?.focus(), 0);
  }, [resetMakeStore]);

  const canSend =
    !busy && (draft.trim().length > 0 || attachments.length > 0);

  const renderSelectedPresetChips = () =>
    selectedPresets.length > 0 ? (
      <FlexRow gap={SPACING.xs} wrap align="center">
        {selectedPresets.map((preset) => (
          <Chip
            key={preset.id}
            compact
            color="primary"
            variant="outlined"
            label={presetText(t, preset).name}
            onDelete={() =>
              setPresetIds((prev) => prev.filter((id) => id !== preset.id))
            }
          />
        ))}
      </FlexRow>
    ) : null;

  const renderComposer = (docked: boolean) => (
    <Box
      component="form"
      onSubmit={(event: React.FormEvent) => {
        event.preventDefault();
        void handleSend();
      }}
      onDragOver={(event: React.DragEvent) => {
        event.preventDefault();
        if (!dragOver) setDragOver(true);
      }}
      onDragLeave={(event: React.DragEvent) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setDragOver(false);
        }
      }}
      onDrop={(event: React.DragEvent) => {
        event.preventDefault();
        setDragOver(false);
        addImageFiles(Array.from(event.dataTransfer?.files ?? []));
      }}
      sx={{
        width: "100%",
        maxWidth: 720,
        mx: "auto",
        backgroundColor: dragOver
          ? `color-mix(in srgb, ${theme.vars.palette.primary.main} 8%, ${theme.vars.palette.background.paper})`
          : theme.vars.palette.background.paper,
        border: `1px solid ${
          dragOver
            ? theme.vars.palette.primary.main
            : theme.vars.palette.divider
        }`,
        borderRadius: BORDER_RADIUS.xl,
        p: docked ? SPACING.sm : SPACING.md,
        pl: SPACING.md,
        display: "flex",
        flexDirection: "column",
        gap: SPACING.sm,
        transition: `border-color ${MOTION.normal}, background-color ${MOTION.fast}`,
        "&:focus-within": {
          borderColor: theme.vars.palette.primary.main
        }
      }}
    >
      {attachments.length > 0 && (
        <FlexRow gap={SPACING.sm} wrap>
          {attachments.map((att) => (
            <Box
              key={att.id}
              title={att.name}
              sx={{
                position: "relative",
                width: 56,
                height: 56,
                borderRadius: BORDER_RADIUS.md,
                border: `1px solid ${theme.vars.palette.divider}`,
                backgroundImage: `url('${att.previewUrl}')`,
                backgroundSize: "cover",
                backgroundPosition: "center"
              }}
            >
              <Box
                component="button"
                type="button"
                aria-label={`Remove ${att.name}`}
                onClick={() => handleRemoveAttachment(att)}
                sx={{
                  position: "absolute",
                  top: -6,
                  right: -6,
                  width: 20,
                  height: 20,
                  borderRadius: BORDER_RADIUS.pill,
                  border: `1px solid ${theme.vars.palette.divider}`,
                  backgroundColor: theme.vars.palette.background.paper,
                  color: theme.vars.palette.text.primary,
                  display: "grid",
                  placeItems: "center",
                  p: 0,
                  cursor: "pointer"
                }}
              >
                <CloseOutlinedIcon sx={{ fontSize: 12 }} />
              </Box>
            </Box>
          ))}
        </FlexRow>
      )}

      {docked && renderSelectedPresetChips()}

      {docked ? (
        <FlexRow align="center" gap={SPACING.xs}>
          <Tooltip title="Attach pictures">
            <ToolbarIconButton
              aria-label="Attach pictures"
              onClick={() => fileInputRef.current?.click()}
            >
              <AttachFileRoundedIcon fontSize="small" />
            </ToolbarIconButton>
          </Tooltip>
          <Tooltip title="Presets">
            <ToolbarIconButton
              aria-label="Presets"
              onClick={() => setPresetsOpen(true)}
              sx={
                presetIds.length > 0
                  ? { color: theme.vars.palette.primary.main }
                  : undefined
              }
            >
              <AutoAwesomeRoundedIcon fontSize="small" />
            </ToolbarIconButton>
          </Tooltip>
          <Box
            component="textarea"
            ref={promptRef}
            rows={1}
            aria-label="Ask for a change"
            placeholder="Ask for a change"
            value={draft}
            onPaste={handlePaste}
            onChange={(event: React.ChangeEvent<HTMLTextAreaElement>) =>
              setDraft(event.target.value)
            }
            onKeyDown={(event: React.KeyboardEvent<HTMLTextAreaElement>) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                void handleSend();
              }
            }}
            sx={{
              flex: 1,
              background: "none",
              border: 0,
              outline: 0,
              resize: "none",
              p: 0.5,
              color: theme.vars.palette.text.primary,
              fontFamily: "inherit",
              fontSize: theme.typography.body1.fontSize,
              lineHeight: 1.45,
              maxHeight: 140,
              "&::placeholder": {
                color: theme.vars.palette.text.secondary,
                opacity: 1
              }
            }}
          />
          <Box
            component="button"
            type="submit"
            aria-label="Send"
            disabled={!canSend}
            sx={{
              width: 32,
              height: 32,
              borderRadius: BORDER_RADIUS.pill,
              border: 0,
              display: "grid",
              placeItems: "center",
              p: 0,
              flexShrink: 0,
              cursor: canSend ? "pointer" : "default",
              backgroundColor: canSend
                ? theme.vars.palette.primary.main
                : theme.vars.palette.action.selected,
              color: canSend
                ? theme.vars.palette.primary.contrastText
                : theme.vars.palette.text.disabled
            }}
          >
            <ArrowUpwardRoundedIcon sx={{ fontSize: 16 }} />
          </Box>
        </FlexRow>
      ) : (
        <>
          <Box
            component="textarea"
            ref={promptRef}
            rows={3}
            aria-label="Describe what you want to make"
            placeholder="A 30-second video of a fox in the first snow, vertical, for Instagram"
            value={draft}
            onPaste={handlePaste}
            onChange={(event: React.ChangeEvent<HTMLTextAreaElement>) =>
              setDraft(event.target.value)
            }
            onKeyDown={(event: React.KeyboardEvent<HTMLTextAreaElement>) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                void handleSend();
              }
            }}
            sx={{
              width: "100%",
              background: "none",
              border: 0,
              outline: 0,
              resize: "none",
              p: 0.5,
              color: theme.vars.palette.text.primary,
              fontFamily: "inherit",
              fontSize: theme.typography.body1.fontSize,
              lineHeight: 1.45,
              minHeight: 72,
              maxHeight: 180,
              "&::placeholder": {
                color: theme.vars.palette.text.secondary,
                opacity: 1
              }
            }}
          />
          {renderSelectedPresetChips()}
          <FlexRow align="center" gap={SPACING.sm} wrap>
            <EditorButton
              size="small"
              variant="outlined"
              color="inherit"
              startIcon={<AttachFileRoundedIcon />}
              onClick={() => fileInputRef.current?.click()}
              sx={{
                borderColor: theme.vars.palette.divider,
                color: theme.vars.palette.text.primary
              }}
            >
              Attach pictures
            </EditorButton>
            <EditorButton
              size="small"
              variant="outlined"
              color={presetIds.length > 0 ? "primary" : "inherit"}
              startIcon={<AutoAwesomeRoundedIcon />}
              onClick={() => setPresetsOpen(true)}
              sx={
                presetIds.length > 0
                  ? undefined
                  : {
                      borderColor: theme.vars.palette.divider,
                      color: theme.vars.palette.text.primary
                    }
              }
            >
              {presetIds.length > 0
                ? `Presets (${presetIds.length})`
                : "Presets"}
            </EditorButton>
            <FlexRow sx={{ flex: 1 }} />
            <Box
              component="button"
              type="submit"
              aria-label="Send"
              disabled={!canSend}
              sx={{
                width: 32,
                height: 32,
                borderRadius: BORDER_RADIUS.pill,
                border: 0,
                display: "grid",
                placeItems: "center",
                p: 0,
                flexShrink: 0,
                cursor: canSend ? "pointer" : "default",
                backgroundColor: canSend
                  ? theme.vars.palette.primary.main
                  : theme.vars.palette.action.selected,
                color: canSend
                  ? theme.vars.palette.primary.contrastText
                  : theme.vars.palette.text.disabled
              }}
            >
              <ArrowUpwardRoundedIcon sx={{ fontSize: 16 }} />
            </Box>
          </FlexRow>
        </>
      )}
    </Box>
  );

  return (
    <StudioShell showBack={false}>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={handleFilePick}
      />

      <FlexColumn
        sx={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          px: SPACING.lg,
          py: SPACING.xl
        }}
      >
        {!conversation ? (
          <FlexColumn
            gap={SPACING.lg}
            sx={{
              width: "100%",
              maxWidth: 720,
              mx: "auto",
              pt: { xs: SPACING.md, sm: SPACING.xl }
            }}
          >
            <FlexColumn gap={SPACING.xs}>
              <Text size="big" weight={600}>
                What do you want to make?
              </Text>
              <Text size="normal" color="secondary">
                Describe a picture or a video. The first result arrives before
                any setup.
              </Text>
            </FlexColumn>

            {startError && (
              <AlertBanner
                severity="error"
                title={t("screen_remaining.studio.startErrorTitle")}
                action={
                  <ReportBugButton
                    label={t("screen_remaining.studio.reportFailure")}
                    variant="outlined"
                    size="small"
                    context={{
                      source: "manual",
                      summary: t("screen_remaining.studio.createError"),
                      errorText: startError
                    }}
                  />
                }
              >
                {startError}
              </AlertBanner>
            )}

            {renderComposer(false)}

            <Text
              size="smaller"
              color="secondary"
              sx={{
                fontFamily: "var(--font-mono)",
                letterSpacing: "0.08em",
                textTransform: "uppercase"
              }}
            >
              Or start from one of these
            </Text>

            <Box
              sx={{
                display: "grid",
                gridTemplateColumns: { xs: "1fr", sm: "repeat(2, 1fr)" },
                gap: SPACING.md
              }}
            >
              {STUDIO_MAKE_EXAMPLES.map((example) => {
                const pressed = pickedExample === example.id;
                return (
                  <Box
                    key={example.id}
                    component="button"
                    type="button"
                    aria-pressed={pressed}
                    onClick={() => {
                      setPickedExample(example.id);
                      setDraft(example.prompt);
                      promptRef.current?.focus();
                    }}
                    sx={{
                      textAlign: "left",
                      p: SPACING.md,
                      borderRadius: BORDER_RADIUS.lg,
                      border: `1px solid ${
                        pressed
                          ? theme.vars.palette.primary.main
                          : theme.vars.palette.divider
                      }`,
                      backgroundColor: pressed
                        ? `color-mix(in srgb, ${theme.vars.palette.primary.main} 12%, transparent)`
                        : theme.vars.palette.background.paper,
                      cursor: "pointer",
                      display: "flex",
                      flexDirection: "column",
                      gap: SPACING.xs,
                      transition: `border-color ${MOTION.normal}, background-color ${MOTION.fast}`,
                      "&:hover": {
                        borderColor: theme.vars.palette.primary.main
                      }
                    }}
                  >
                    <Text size="small" weight={600}>
                      {example.title}
                    </Text>
                    <Text size="small" color="secondary">
                      {example.description}
                    </Text>
                    <Text
                      size="smaller"
                      sx={{
                        mt: SPACING.xs,
                        fontFamily: "var(--font-mono)",
                        color: theme.vars.palette.primary.main
                      }}
                    >
                      {example.hint}
                    </Text>
                  </Box>
                );
              })}
            </Box>

            <FlexRow align="center" gap={SPACING.sm} wrap>
              <Text size="smaller" color="secondary" sx={{ flex: 1 }}>
                {pickedExample
                  ? "The example is in the box. Change it if you like, then press send."
                  : "Or start from a blank document:"}
              </Text>
              <EditorButton
                size="small"
                variant="text"
                startIcon={<TheatersRoundedIcon />}
                disabled={blankBusy !== null}
                loading={blankBusy === "storyboard"}
                onClick={handleStartBlankStoryboard}
              >
                {t("screen_remaining.studio.newStoryboard")}
              </EditorButton>
              <EditorButton
                size="small"
                variant="text"
                startIcon={<RecordVoiceOverRoundedIcon />}
                disabled={blankBusy !== null}
                loading={blankBusy === "script"}
                onClick={handleStartBlankScript}
              >
                {t("screen_remaining.studio.newScript")}
              </EditorButton>
            </FlexRow>
          </FlexColumn>
        ) : (
          <FlexColumn
            gap={SPACING.md}
            sx={{ width: "100%", maxWidth: 720, mx: "auto", pb: SPACING.xl }}
          >
            <FlexRow align="center" gap={SPACING.md}>
              <Text size="big" weight={600} sx={{ flex: 1 }}>
                {conversation.title}
              </Text>
              <EditorButton
                size="small"
                variant="text"
                startIcon={<AddOutlinedIcon />}
                onClick={handleReset}
              >
                Make something new
              </EditorButton>
            </FlexRow>

            {startError && (
              <AlertBanner severity="error">{startError}</AlertBanner>
            )}

            {conversation.entries.map((entry) => {
              if (entry.kind === "me") {
                return (
                  <FlexColumn
                    key={entry.id}
                    gap={SPACING.sm}
                    sx={{
                      alignSelf: "flex-end",
                      maxWidth: "80%",
                      px: SPACING.md,
                      py: SPACING.sm,
                      backgroundColor: theme.vars.palette.action.selected,
                      borderRadius: `${BORDER_RADIUS.xl} ${BORDER_RADIUS.xl} ${BORDER_RADIUS.sm} ${BORDER_RADIUS.xl}`,
                      overflowWrap: "anywhere"
                    }}
                  >
                    {entry.attachments.length > 0 && (
                      <FlexRow gap={SPACING.xs} wrap>
                        {entry.attachments.map((att) => (
                          <Box
                            key={att.id}
                            title={att.name}
                            sx={{
                              width: 48,
                              height: 48,
                              borderRadius: BORDER_RADIUS.md,
                              backgroundImage: `url('${att.previewUrl}')`,
                              backgroundSize: "cover",
                              backgroundPosition: "center"
                            }}
                          />
                        ))}
                      </FlexRow>
                    )}
                    {entry.text && <Text size="normal">{entry.text}</Text>}
                    {entry.presetIds && entry.presetIds.length > 0 && (
                      <FlexRow gap={SPACING.xs} wrap>
                        {entry.presetIds.map((id) => (
                          <Chip
                            key={id}
                            compact
                            label={presetLabelById(id)}
                          />
                        ))}
                      </FlexRow>
                    )}
                  </FlexColumn>
                );
              }

              if (entry.kind === "note") {
                return (
                  <Text
                    key={entry.id}
                    size="normal"
                    sx={{ maxWidth: "60ch" }}
                  >
                    {entry.text}
                  </Text>
                );
              }

              if (entry.kind === "plan") {
                return (
                  <StudioPlanCard
                    key={entry.id}
                    boardId={entry.boardId}
                    title={entry.title}
                    prompt={entry.prompt}
                    formatId={entry.formatId}
                    expectedShotCount={entry.expectedShotCount}
                    durationSec={entry.durationSec}
                    directing={directing}
                    directError={directError}
                    assembling={assembling}
                    autoDirectShotCount={entry.autoDirectShotCount}
                    onAutoDirect={(boardId, shotCount) => {
                      void direct(boardId, shotCount).catch(() => undefined);
                    }}
                    onEditIdea={(p) => {
                      setDraft(p);
                      promptRef.current?.focus();
                    }}
                    onReplanFormat={handleReplanFormat}
                    onApplyLook={handleApplyLook}
                    onOpenEditor={(boardId) =>
                      navigate(`/studio/storyboard/${boardId}`)
                    }
                    onAssembleTimeline={handleAssembleTimeline}
                  />
                );
              }

              return (
                <StudioImagesCard
                  key={entry.id}
                  title={entry.title}
                  requestIds={entry.requestIds}
                  modelLabel={STUDIO_STILL_MODEL.name}
                  submitError={entry.submitError}
                  onMakeMore={() => {
                    void launchImageBatch(
                      entry.prompt,
                      entry.title,
                      [],
                      entry.presetIds ?? presetIds
                    );
                  }}
                  onAnimateImage={(assetId, name) => {
                    const animatePrompt = `Animate ${name} with slow cinematic camera movement`;
                    appendEntries([
                      {
                        id: nextEntryId("note"),
                        kind: "note",
                        text: `Starting a video plan from ${name}.`
                      }
                    ]);
                    void launchVideoPlan(
                      animatePrompt,
                      entry.title,
                      "slideshow",
                      [
                        {
                          id: nextEntryId("att"),
                          name,
                          previewUrl: "",
                          assetId
                        }
                      ],
                      presetIds
                    );
                  }}
                />
              );
            })}

            {busy && <ThinkingIndicator label="Working on it" />}
            <div ref={threadEndRef} />
          </FlexColumn>
        )}
      </FlexColumn>

      {conversation && (
        <Box
          sx={{
            flexShrink: 0,
            borderTop: `1px solid ${theme.vars.palette.divider}`,
            backgroundColor: theme.vars.palette.background.default,
            px: SPACING.lg,
            py: SPACING.md
          }}
        >
          {renderComposer(true)}
        </Box>
      )}

      <Dialog
        open={presetsOpen}
        onClose={() => setPresetsOpen(false)}
        title="Presets"
        maxWidth="md"
        fullWidth
        actions={
          <FlexRow gap={SPACING.sm}>
            {presetIds.length > 0 && (
              <EditorButton
                size="small"
                variant="text"
                onClick={() => setPresetIds([])}
              >
                Clear
              </EditorButton>
            )}
            <EditorButton
              size="small"
              variant="contained"
              onClick={() => setPresetsOpen(false)}
            >
              Done
            </EditorButton>
          </FlexRow>
        }
      >
        {presetsOpen ? (
          <PresetPicker
            presets={MEDIA_PRESETS}
            value={presetIds}
            onChange={setPresetIds}
          />
        ) : null}
      </Dialog>
    </StudioShell>
  );
};

export default StudioHome;
