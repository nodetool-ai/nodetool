/**
 * EntitySurface — studio workspace tab for inspecting and editing a reusable
 * reference (character, location, style, or prop) alongside a docked CodeAct
 * assistant pane.
 */

import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { useTranslation } from "react-i18next";
import useMediaQuery from "@mui/material/useMediaQuery";
import { useTheme } from "@mui/material/styles";
import ArrowBackOutlinedIcon from "@mui/icons-material/ArrowBackOutlined";
import AutoAwesomeOutlinedIcon from "@mui/icons-material/AutoAwesomeOutlined";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import FileUploadOutlinedIcon from "@mui/icons-material/FileUploadOutlined";
import KeyboardArrowDownIcon from "@mui/icons-material/KeyboardArrowDown";
import PhotoLibraryOutlinedIcon from "@mui/icons-material/PhotoLibraryOutlined";
import {
  AssistantToggle,
  BORDER_RADIUS,
  Box,
  Caption,
  Card,
  ConfirmDialog,
  EditorButton,
  EditorMenu,
  EmptyState,
  FieldError,
  FlexColumn,
  FlexRow,
  LoadingSpinner,
  MenuItemPrimitive,
  MOTION,
  PANEL_HEADER_HEIGHT,
  ResponsiveImage,
  SaveStatus,
  ScrollArea,
  SPACING,
  TabGroup,
  Text,
  Tooltip,
  TYPOGRAPHY,
  focusRing
} from "../ui_primitives";
import ErrorBanner from "../support/ErrorBanner";
import { useDeleteEntity, useEntity } from "../../serverState/useEntities";
import { useAssetStore } from "../../stores/AssetStore";
import { useDocumentDraftStore } from "../../stores/DocumentDraftStore";
import {
  useWorkspaceTabsStore,
  type WorkspaceTab
} from "../../stores/WorkspaceTabsStore";
import { useContextCommands } from "../../hooks/useContextCommands";
import type { ContextCommand } from "../../stores/CommandMenuStore";
import { mediaRefFromAsset } from "../../utils/mediaRef";
import ResizableSideDock from "../chat/assistant/ResizableSideDock";
import EntityAssetPickerDialog from "../entities/EntityAssetPickerDialog";
import EntityAgentPanel from "../entities/EntityAgentPanel";
import {
  ENTITY_KINDS,
  EntityEditorFields,
  useEntityEditorState
} from "../entities/EntityEditorForm";
import GenerateReferenceDialog from "../entities/GenerateReferenceDialog";
import { DocumentMoreMenu, explicitSaveStatus } from "./documentBarParts";
import { openPageTab } from "./openPageTab";

const STUDIO_MAX_WIDTH = 1120;
const AUTOSAVE_DELAY_MS = 600;

type MobilePane = "reference" | "assistant";
const MOBILE_PANES: readonly MobilePane[] = ["reference", "assistant"];
const isMobilePane = (value: string): value is MobilePane =>
  (MOBILE_PANES as readonly string[]).includes(value);

interface EntitySurfaceProps {
  readonly refId: string;
  readonly active: boolean;
  readonly tab: WorkspaceTab;
}

const EntitySurfaceInternal: React.FC<EntitySurfaceProps> = ({
  refId,
  active,
  tab
}) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const isNarrowDesktop = useMediaQuery(theme.breakpoints.down("md"));

  const { data: entity, isLoading, error } = useEntity(refId);
  const deleteEntity = useDeleteEntity();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [generatorOpen, setGeneratorOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [assistantOpen, setAssistantOpen] = useState(() => !isNarrowDesktop);
  const [mobilePane, setMobilePane] = useState<MobilePane>("reference");
  const [mobileAssistantActionsEl, setMobileAssistantActionsEl] =
    useState<HTMLDivElement | null>(null);
  const [titleEditing, setTitleEditing] = useState(false);
  const [kindMenuAnchor, setKindMenuAnchor] = useState<HTMLElement | null>(
    null
  );
  const titleInputRef = useRef<HTMLInputElement>(null);
  const titleBeforeEditRef = useRef("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const scopedProjectId = entity?.project_id ?? tab.projectId;

  const editor = useEntityEditorState({
    assetId: refId,
    entity: entity ?? undefined,
    projectId: scopedProjectId,
    active: Boolean(entity)
  });

  const untitledLabel = t("screens4_22.entities.untitled");

  // Keep the workspace tab title in sync with the loaded reference name.
  useEffect(() => {
    if (!entity) {
      return;
    }
    const nextTitle = entity.name.trim() || untitledLabel;
    useWorkspaceTabsStore.getState().setTitle(refId, "entity", nextTitle);
  }, [entity, refId, untitledLabel]);

  // Register unsaved/saving state so closing the tab prompts when dirty.
  useEffect(() => {
    if (!entity) {
      useDocumentDraftStore.getState().discardDraft(tab.id);
      return;
    }
    useDocumentDraftStore.getState().setDirty(tab.id, editor.isDirty);
  }, [entity, tab.id, editor.isDirty]);

  useEffect(() => {
    useDocumentDraftStore.getState().setSaving(tab.id, editor.isSaving);
  }, [tab.id, editor.isSaving]);

  useEffect(
    () => () => {
      useDocumentDraftStore.getState().discardDraft(tab.id);
    },
    [tab.id]
  );

  const handleSave = useCallback(() => {
    if (!editor.canSave || editor.isSaving) {
      return;
    }
    void editor.save();
  }, [editor]);

  // Flush valid local edits before an assistant turn so the server sees them.
  const handleBeforeAssistantSend = useCallback(async () => {
    if (editor.isDirty && editor.canSave && !editor.isSaving) {
      await editor.save();
    }
  }, [editor]);

  // Autosave valid edits after a short quiet pause; paused on error until edit/retry.
  useEffect(() => {
    if (
      !entity ||
      !editor.isDirty ||
      !editor.canSave ||
      editor.isSaving ||
      editor.isError
    ) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      void editor.save();
    }, AUTOSAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [
    entity,
    editor.isDirty,
    editor.canSave,
    editor.isSaving,
    editor.isError,
    editor.values,
    editor.save
  ]);

  // Cmd+S / Ctrl+S saves while this reference tab is active.
  useEffect(() => {
    if (!active || !entity) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        event.key.toLowerCase() === "s"
      ) {
        event.preventDefault();
        if (editor.canSave && editor.isDirty && !editor.isSaving) {
          void editor.save();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [active, entity, editor]);

  const toggleAssistant = useCallback(() => {
    setAssistantOpen((open) => !open);
  }, []);

  const menuCommands = useMemo<ContextCommand[]>(() => {
    if (!entity || isMobile) {
      return [];
    }
    return [
      {
        id: "assistant",
        label: assistantOpen
          ? t("screens4_22.entities.hideAssistant", {
              defaultValue: "Hide assistant"
            })
          : t("screens4_22.entities.showAssistant", {
              defaultValue: "Show assistant"
            }),
        run: toggleAssistant
      }
    ];
  }, [assistantOpen, entity, isMobile, t, toggleAssistant]);

  useContextCommands(
    t("screens4_22.entities.menuHeading", { defaultValue: "Reference" }),
    menuCommands,
    active
  );

  const handleBackToReferences = useCallback(() => {
    openPageTab("entities");
  }, []);

  const handleCloseTab = useCallback(() => {
    useDocumentDraftStore.getState().discardDraft(tab.id);
    useWorkspaceTabsStore.getState().closeTab(tab.id);
  }, [tab.id]);

  const handleConfirmDelete = useCallback(async () => {
    if (!entity) {
      return;
    }
    setConfirmDelete(false);
    try {
      await deleteEntity.mutateAsync(entity.id);
    } catch {
      // Deletion error leaves the tab open so the user can retry.
    }
  }, [deleteEntity, entity]);

  const handlePickImage = useCallback(
    (picked: string) => {
      editor.setField("referenceAssetId", picked);
      setPickerOpen(false);
    },
    [editor]
  );

  const handleGeneratedImage = useCallback(
    (picked: string) => {
      editor.setField("referenceAssetId", picked);
    },
    [editor]
  );

  const handleUploadImage = useCallback(
    async (files: File[]) => {
      const file = files[0];
      if (!file) {
        return;
      }
      setUploadError(null);
      setUploading(true);
      try {
        const asset = await useAssetStore
          .getState()
          .createAsset(
            file,
            undefined,
            undefined,
            undefined,
            "file",
            scopedProjectId
          );
        editor.setField("referenceAssetId", asset.id);
      } catch (err) {
        setUploadError(err instanceof Error ? err.message : String(err));
      } finally {
        setUploading(false);
      }
    },
    [editor, scopedProjectId]
  );

  const handleStartTitleEdit = useCallback(() => {
    titleBeforeEditRef.current = editor.values.name;
    setTitleEditing(true);
    window.setTimeout(() => {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    }, 0);
  }, [editor.values.name]);

  const handleTitleCommit = useCallback(() => {
    const trimmed = editor.values.name.trim();
    if (!trimmed) {
      return;
    }
    if (trimmed !== editor.values.name) {
      editor.setField("name", trimmed);
    }
    setTitleEditing(false);
  }, [editor]);

  const handleTitleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Enter") {
        event.preventDefault();
        handleTitleCommit();
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        if (titleBeforeEditRef.current.trim()) {
          editor.setField("name", titleBeforeEditRef.current);
          setTitleEditing(false);
        }
      }
    },
    [editor, handleTitleCommit]
  );

  const mobileTabs = useMemo(
    () => [
      {
        value: "reference",
        label: t("screens4_22.entities.tabReference", {
          defaultValue: "Reference"
        })
      },
      {
        value: "assistant",
        label: t("screens4_22.entities.tabAssistant", {
          defaultValue: "Assistant"
        })
      }
    ],
    [t]
  );

  if (isLoading) {
    return (
      <FlexColumn
        fullWidth
        fullHeight
        sx={{ alignItems: "center", justifyContent: "center" }}
      >
        <LoadingSpinner text={t("screens4_22.entities.loadingEntities")} />
      </FlexColumn>
    );
  }

  if (error || !entity) {
    return (
      <FlexColumn
        fullWidth
        fullHeight
        gap={SPACING.lg}
        sx={{
          alignItems: "center",
          justifyContent: "center",
          px: SPACING.xl
        }}
      >
        {error ? (
          <ErrorBanner
            report={{
              source: "panel-crash",
              summary: t("screens4_22.entities.editEntity"),
              errorText: error.message,
              stackTrace: error instanceof Error ? error.stack : undefined
            }}
          >
            {error.message || t("screens4_22.entities.saveFailed")}
          </ErrorBanner>
        ) : (
          <EmptyState
            variant="empty"
            title={t("screens4_22.entities.emptyTitle")}
            description={t("screens4_22.entities.libraryEmptyDescription")}
            actionText={t("screens4_22.entities.backToEntities")}
            onAction={handleBackToReferences}
          />
        )}
        <FlexRow align="center" gap={SPACING.sm}>
          {error && (
            <EditorButton
              variant="text"
              color="inherit"
              startIcon={<ArrowBackOutlinedIcon />}
              onClick={handleBackToReferences}
            >
              {t("screens4_22.entities.backToEntities")}
            </EditorButton>
          )}
          <EditorButton
            variant="outlined"
            color="inherit"
            onClick={handleCloseTab}
          >
            {t("common.close")}
          </EditorButton>
        </FlexRow>
      </FlexColumn>
    );
  }

  const displayName = editor.values.name.trim() || untitledLabel;
  const nameEmpty = editor.values.name.trim().length === 0;
  const heroLocator =
    editor.values.referenceAssetId &&
    editor.values.referenceAssetId !== entity.id
      ? mediaRefFromAsset({ id: editor.values.referenceAssetId }, "image")
      : (entity.reference_images?.[0] ??
        mediaRefFromAsset(
          { id: editor.values.referenceAssetId || entity.id },
          "image"
        ));

  const referenceVisible = !isMobile || mobilePane === "reference";
  const assistantVisible = isMobile
    ? mobilePane === "assistant"
    : assistantOpen;

  const saveStatusNode = (
    <SaveStatus
      state={explicitSaveStatus({
        saving: editor.isSaving,
        dirty: editor.isDirty,
        failed: editor.isError
      })}
      onRetry={handleSave}
    />
  );

  const moreMenuNode = (
    <DocumentMoreMenu
      items={(close) => [
        <MenuItemPrimitive
          key="delete"
          label={t("screens4_22.entities.removeEntity")}
          icon={<DeleteOutlineIcon fontSize="small" />}
          color="error"
          disabled={deleteEntity.isPending}
          onClick={() => {
            close();
            setConfirmDelete(true);
          }}
        />
      ]}
    />
  );

  const identityControlsNode = (
    <FlexColumn gap={SPACING.micro} sx={{ minWidth: 0, flex: "0 1 auto" }}>
      <FlexRow align="center" gap={SPACING.sm} sx={{ minWidth: 0 }}>
        {titleEditing || nameEmpty ? (
          <Box
            ref={titleInputRef}
            component="input"
            type="text"
            aria-label={t("screens4_22.entities.name")}
            aria-invalid={nameEmpty}
            value={editor.values.name}
            placeholder={t("screens4_22.entities.namePlaceholder", {
              defaultValue: "Reference name"
            })}
            onChange={(event) => editor.setField("name", event.target.value)}
            onBlur={handleTitleCommit}
            onKeyDown={handleTitleKeyDown}
            sx={{
              ...TYPOGRAPHY.sans.title,
              color: theme.vars.palette.text.primary,
              backgroundColor: theme.vars.palette.background.paper,
              border: `1px solid ${
                nameEmpty
                  ? theme.vars.palette.error.main
                  : theme.vars.palette.primary.main
              }`,
              borderRadius: BORDER_RADIUS.sm,
              px: SPACING.sm,
              py: SPACING.micro,
              outline: "none",
              minWidth: 140,
              maxWidth: 320,
              "&::placeholder": {
                color: theme.vars.palette.text.secondary,
                opacity: 1
              }
            }}
          />
        ) : (
          <Box
            component="button"
            type="button"
            onClick={handleStartTitleEdit}
            aria-label={t("screens4_22.entities.renameReference", {
              name: displayName,
              defaultValue: "Rename {{name}}"
            })}
            sx={{
              display: "inline-flex",
              alignItems: "center",
              gap: SPACING.xs,
              minWidth: 0,
              maxWidth: "100%",
              px: SPACING.xs,
              py: SPACING.micro,
              ml: -SPACING.xs,
              borderRadius: BORDER_RADIUS.sm,
              border: "1px solid transparent",
              background: "transparent",
              color: theme.vars.palette.text.primary,
              cursor: "pointer",
              textAlign: "left",
              transition: `${MOTION.background}, ${MOTION.border}`,
              "& .entity-title-edit-icon": {
                opacity: 0.45,
                color: theme.vars.palette.text.secondary,
                flexShrink: 0,
                transition: MOTION.opacity
              },
              "&:hover": {
                borderColor: theme.vars.palette.divider,
                backgroundColor: theme.vars.palette.action.hover,
                "& .entity-title-edit-icon": {
                  opacity: 1
                }
              },
              "&:focus-visible": {
                ...focusRing(theme),
                "& .entity-title-edit-icon": {
                  opacity: 1
                }
              }
            }}
          >
            <Text size="big" weight={600} component="h1" truncate>
              {displayName}
            </Text>
            <EditOutlinedIcon
              fontSize="small"
              className="entity-title-edit-icon"
              aria-hidden="true"
            />
          </Box>
        )}

        <Box
          component="button"
          type="button"
          aria-haspopup="menu"
          aria-expanded={Boolean(kindMenuAnchor)}
          aria-label={t("screens4_22.entities.changeKind", {
            defaultValue: "Reference kind"
          })}
          onClick={(event) => setKindMenuAnchor(event.currentTarget)}
          sx={{
            display: "inline-flex",
            alignItems: "center",
            gap: SPACING.micro,
            flexShrink: 0,
            px: SPACING.sm,
            py: SPACING.micro,
            borderRadius: BORDER_RADIUS.pill,
            border: `1px solid ${theme.vars.palette.divider}`,
            backgroundColor: "transparent",
            color: theme.vars.palette.text.secondary,
            cursor: "pointer",
            transition: `${MOTION.background}, ${MOTION.border}, color ${MOTION.fast}`,
            "&:hover": {
              backgroundColor: theme.vars.palette.action.hover,
              color: theme.vars.palette.text.primary
            },
            "&:focus-visible": focusRing(theme)
          }}
        >
          <Caption component="span" sx={{ color: "inherit", fontWeight: 500 }}>
            {t(`screens4_22.entities.kinds.${editor.values.kind}`)}
          </Caption>
          <KeyboardArrowDownIcon fontSize="small" aria-hidden="true" />
        </Box>
      </FlexRow>

      {nameEmpty && (
        <FieldError alert>
          {t("screens4_22.entities.nameRequired", {
            defaultValue: "Name is required"
          })}
        </FieldError>
      )}
    </FlexColumn>
  );

  return (
    <FlexColumn fullHeight sx={{ minHeight: 0 }}>
      {isMobile && (
        <FlexRow
          align="center"
          gap={SPACING.xs}
          sx={{
            flexShrink: 0,
            px: SPACING.sm,
            borderBottom: `1px solid ${theme.vars.palette.divider}`
          }}
        >
          <Box sx={{ flex: "0 1 auto", minWidth: 0 }}>
            <TabGroup
              tabs={mobileTabs}
              value={mobilePane}
              onChange={(value) => {
                if (isMobilePane(value)) {
                  setMobilePane(value);
                }
              }}
              size="small"
            />
          </Box>
          <FlexRow
            align="center"
            gap={SPACING.xs}
            sx={{ ml: "auto", flexShrink: 0 }}
          >
            {mobilePane === "reference" && (
              <>
                {saveStatusNode}
                {moreMenuNode}
              </>
            )}
            <Box
              ref={setMobileAssistantActionsEl}
              sx={{
                display: mobilePane === "assistant" ? "flex" : "none",
                alignItems: "center",
                flexShrink: 0,
                "& .panel-header": {
                  borderBottom: "none",
                  minHeight: "auto",
                  paddingInline: 0,
                  width: "auto"
                }
              }}
            />
          </FlexRow>
        </FlexRow>
      )}

      <FlexRow sx={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
        <Box
          sx={{
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            display: referenceVisible ? "flex" : "none",
            flexDirection: "column",
            containerType: "inline-size"
          }}
        >
          {!isMobile && (
            <FlexRow
              align="center"
              justify="space-between"
              gap={SPACING.md}
              sx={{
                flexShrink: 0,
                minHeight: PANEL_HEADER_HEIGHT,
                px: SPACING.xxl,
                py: SPACING.sm,
                borderBottom: `1px solid ${theme.vars.palette.divider}`
              }}
            >
              {identityControlsNode}
              <FlexRow
                align="center"
                gap={SPACING.sm}
                sx={{ flexShrink: 0, ml: "auto" }}
              >
                {saveStatusNode}
                <AssistantToggle
                  open={assistantOpen}
                  onToggle={toggleAssistant}
                />
                {moreMenuNode}
              </FlexRow>
            </FlexRow>
          )}

          <ScrollArea fullHeight>
            <FlexColumn
              gap={SPACING.lg}
              sx={{
                width: "100%",
                maxWidth: STUDIO_MAX_WIDTH,
                mx: "auto",
                px: { xs: SPACING.xl, sm: SPACING.xxl },
                py: { xs: SPACING.lg, sm: SPACING.xl }
              }}
            >
              {isMobile && identityControlsNode}

              {deleteEntity.isError && (
                <ErrorBanner
                  report={{
                    source: "panel-crash",
                    summary: t("screens4_22.entities.removeEntity"),
                    errorText:
                      deleteEntity.error instanceof Error
                        ? deleteEntity.error.message
                        : undefined,
                    stackTrace:
                      deleteEntity.error instanceof Error
                        ? deleteEntity.error.stack
                        : undefined
                  }}
                >
                  {deleteEntity.error instanceof Error &&
                  deleteEntity.error.message
                    ? deleteEntity.error.message
                    : t("screens4_22.entities.saveFailed")}
                </ErrorBanner>
              )}

              <Box
                sx={{
                  display: "grid",
                  gridTemplateColumns: "minmax(0, 1fr)",
                  gap: SPACING.xxl,
                  alignItems: "start",
                  "@container (min-width: 680px)": {
                    gridTemplateColumns:
                      "minmax(300px, 340px) minmax(0, 1fr)"
                  },
                  "@container (min-width: 900px)": {
                    gridTemplateColumns:
                      "minmax(380px, 480px) minmax(0, 1fr)"
                  }
                }}
              >
                {/* Hero reference image showcase */}
                <Card
                  variant="outlined"
                  padding="none"
                  data-testid="entity-hero-card"
                  sx={{
                    overflow: "hidden",
                    borderRadius: BORDER_RADIUS.lg,
                    backgroundColor: theme.vars.palette.background.paper
                  }}
                >
                  <Box
                    sx={{
                      width: "100%",
                      minHeight: heroLocator ? undefined : 240,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: theme.vars.palette.background.default,
                      p: SPACING.md
                    }}
                  >
                    <ResponsiveImage
                      locator={heroLocator}
                      alt={displayName}
                      fit="contain"
                      showSkeleton
                      sx={{
                        width: "100%",
                        height: "auto",
                        minHeight: heroLocator ? undefined : 220,
                        maxHeight: 540,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        borderRadius: BORDER_RADIUS.md,
                        "& img": {
                          width: "auto",
                          height: "auto",
                          maxWidth: "100%",
                          maxHeight: 540,
                          borderRadius: BORDER_RADIUS.md
                        }
                      }}
                    />
                  </Box>

                  <FlexColumn
                    gap={SPACING.sm}
                    sx={{
                      p: SPACING.md,
                      borderTop: `1px solid ${theme.vars.palette.divider}`
                    }}
                  >
                    <Box
                      sx={{
                        display: "grid",
                        gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
                        gap: SPACING.sm
                      }}
                    >
                      <Tooltip
                        describeChild
                        title={t(
                          "screens4_22.entities.imageActionLibraryTooltip",
                          {
                            defaultValue: "Choose an image from your library"
                          }
                        )}
                      >
                        <EditorButton
                          variant="outlined"
                          color="inherit"
                          size="small"
                          startIcon={<PhotoLibraryOutlinedIcon />}
                          onClick={() => setPickerOpen(true)}
                          fullWidth
                        >
                          {t("screens4_22.entities.imageActionLibrary", {
                            defaultValue: "Library"
                          })}
                        </EditorButton>
                      </Tooltip>
                      <Tooltip
                        describeChild
                        title={t(
                          "screens4_22.entities.imageActionUploadTooltip",
                          {
                            defaultValue:
                              "Upload an image from your computer"
                          }
                        )}
                      >
                        <Box component="span" sx={{ display: "block" }}>
                          <EditorButton
                            variant="outlined"
                            color="inherit"
                            size="small"
                            startIcon={<FileUploadOutlinedIcon />}
                            loading={uploading}
                            disabled={uploading}
                            onClick={() => fileInputRef.current?.click()}
                            fullWidth
                          >
                            {uploading
                              ? t("screens4_22.entities.uploading")
                              : t("screens4_22.entities.imageActionUpload", {
                                  defaultValue: "Upload"
                                })}
                          </EditorButton>
                        </Box>
                      </Tooltip>
                      <Tooltip
                        describeChild
                        title={t(
                          "screens4_22.entities.imageActionGenerateTooltip",
                          {
                            defaultValue: "Generate a new reference image"
                          }
                        )}
                      >
                        <EditorButton
                          variant="outlined"
                          color="inherit"
                          size="small"
                          startIcon={<AutoAwesomeOutlinedIcon />}
                          onClick={() => setGeneratorOpen(true)}
                          fullWidth
                        >
                          {t("screens4_22.entities.imageActionGenerate", {
                            defaultValue: "Generate"
                          })}
                        </EditorButton>
                      </Tooltip>
                    </Box>

                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/*"
                      aria-hidden="true"
                      tabIndex={-1}
                      style={{ display: "none" }}
                      onChange={(event) => {
                        const files = Array.from(event.target.files ?? []);
                        event.target.value = "";
                        if (files.length > 0) {
                          void handleUploadImage(files);
                        }
                      }}
                    />

                    {uploadError !== null && (
                      <ErrorBanner
                        report={{
                          source: "operation-failure",
                          summary: "Could not upload reference image",
                          errorText: uploadError
                        }}
                        onDismiss={() => setUploadError(null)}
                      >
                        {t("screens4_22.entities.uploadFailed")}
                      </ErrorBanner>
                    )}
                  </FlexColumn>
                </Card>

                {/* Structured reference metadata */}
                <EntityEditorFields
                  values={editor.values}
                  onChange={editor.setField}
                  isError={editor.isError}
                  projectId={scopedProjectId}
                  showImageField={false}
                  showIdentityFields={false}
                  showExtendedFields
                  lora={entity.lora}
                />
              </Box>
            </FlexColumn>
          </ScrollArea>
        </Box>

        {/* Docked CodeAct assistant — hidden rather than unmounted so the thread survives toggling. */}
        <Box
          data-testid="entity-assistant-dock"
          sx={{
            display: assistantVisible ? "flex" : "none",
            flex: isMobile ? 1 : undefined,
            flexDirection: isMobile ? "column" : "row",
            minWidth: 0,
            minHeight: 0
          }}
        >
          <ResizableSideDock
            storageKey="entity_assistant"
            defaultWidth={360}
            minWidth={300}
            maxWidth={520}
            ariaLabel={t("screens4_22.entities.resizeAssistant", {
              defaultValue: "Resize reference assistant"
            })}
            enabled={!isMobile}
          >
            <EntityAgentPanel
              entityId={entity.id}
              name={displayName}
              onBeforeSend={handleBeforeAssistantSend}
              compactHeaderHost={isMobile ? mobileAssistantActionsEl : null}
            />
          </ResizableSideDock>
        </Box>
      </FlexRow>

      <EditorMenu
        anchorEl={kindMenuAnchor}
        open={Boolean(kindMenuAnchor)}
        onClose={() => setKindMenuAnchor(null)}
      >
        {ENTITY_KINDS.map((kindOption) => (
          <MenuItemPrimitive
            key={kindOption}
            label={t(`screens4_22.entities.kinds.${kindOption}`)}
            checkable="radio"
            checked={editor.values.kind === kindOption}
            onClick={() => {
              editor.setField("kind", kindOption);
              setKindMenuAnchor(null);
            }}
          />
        ))}
      </EditorMenu>

      <EntityAssetPickerDialog
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onPick={handlePickImage}
        projectId={scopedProjectId}
      />

      {generatorOpen ? (
        <GenerateReferenceDialog
          open
          name={editor.values.name.trim()}
          kind={editor.values.kind}
          descriptor={editor.values.descriptor}
          currentAssetId={editor.values.referenceAssetId}
          onClose={() => setGeneratorOpen(false)}
          onPick={handleGeneratedImage}
        />
      ) : null}

      <ConfirmDialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => void handleConfirmDelete()}
        title={t("i18n-next31.documents.deleteConfirmTitle", {
          type: t("i18n-next31.documents.type.entity").toLowerCase()
        })}
        content={t("i18n-next31.documents.deleteEntityDescription", {
          name: displayName
        })}
        confirmText={t("i18n-next31.documents.deleteAction")}
        cancelText={t("i18n-next31.documents.cancel")}
      />
    </FlexColumn>
  );
};

export const EntitySurface = memo(EntitySurfaceInternal);
export default EntitySurface;
