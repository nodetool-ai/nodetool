/**
 * EntityLibrary — the ingredients page: a grid of reusable entities with an
 * "Add entity" flow (pick an image asset, then tag it) plus edit / remove. A
 * standalone page surface opened as a workspace tab.
 */

import React, { memo, useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMediaQuery } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import AddIcon from "@mui/icons-material/AddOutlined";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import type { Entity, EntityKind } from "@nodetool-ai/protocol";
import {
  EmptyState,
  LoadingSpinner,
  FlexRow,
  FlexColumn,
  EditorButton,
  AutoGrid,
  SPACING,
  ToggleGroup,
  ToggleOption
} from "../ui_primitives";
import {
  PROJECT_PAGE_CONTAINER_SX,
  ProjectPageHeader
} from "../pages/ProjectPageHeader";
import {
  useEntities,
  useDeleteEntity
} from "../../serverState/useEntities";
import { useProjects } from "../../hooks/useProjects";
import { openEntityTab } from "./openEntityTab";
import EntitySetupHost from "../setup/entity/EntitySetupHost";
import { clearEntitySetupDraft } from "../setup/entity/entitySetupDraft";
import {
  LOOSE_PROJECT_ID,
  useWorkspaceTabsStore
} from "../../stores/WorkspaceTabsStore";
import { useAuth } from "../../stores/useAuth";
import { useEntityLibraryStore } from "../../stores/EntityLibraryStore";
import ReferenceTile from "../simple_mode/ReferenceTile";
import { ENTITY_KIND_COLOR } from "./entityKind";

/** The kinds, in the order the filter lists them. */
const ENTITY_KINDS = Object.keys(ENTITY_KIND_COLOR) as EntityKind[];
/** Narrowest portrait before the grid drops a column, in px. */
const TILE_MIN_WIDTH = 180;

const EntityLibraryInternal: React.FC = () => {
  const { t } = useTranslation();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const activeProjectId = useWorkspaceTabsStore(
    (state) => state.activeProjectId
  );
  const personalProjectId = useWorkspaceTabsStore(
    (state) => state.personalProjectId
  );
  const authUserId = useAuth((state) => state.user?.id ?? null);
  const scopedProjectId =
    activeProjectId && activeProjectId !== LOOSE_PROJECT_ID
      ? activeProjectId
      : (personalProjectId ?? (authUserId ? `personal:${authUserId}` : null));
  const projectId = scopedProjectId ?? LOOSE_PROJECT_ID;
  const { data: projects } = useProjects();
  const activeProject = projects?.find(
    (project) => project.id === scopedProjectId
  );
  const projectName =
    activeProject?.name ??
    t("pass3_34.projects.selector.personal", "Personal");
  const { data: entities, isLoading } = useEntities(
    scopedProjectId ?? undefined
  );
  const deleteEntity = useDeleteEntity();

  const createRequested = useEntityLibraryStore(
    (state) => state.createRequested
  );
  const createAssetId = useEntityLibraryStore((state) => state.createAssetId);
  const clearCreateRequest = useEntityLibraryStore(
    (state) => state.clearCreateRequest
  );
  // One draft per project, so a half-made entity does not follow the creator
  // into another project's library.
  const draftKey = `entity-library:${projectId}`;
  // Local, so the guided flow ends with this page. A request made before the
  // tab opened (or while it is open) starts it once and is then consumed.
  const [creating, setCreating] = useState(createRequested);
  // The image a request preselected as the reference. It replaces any draft,
  // since the creator just chose this image for a new entity.
  const [startAssetId, setStartAssetId] = useState<string | null>(null);
  useEffect(() => {
    if (createRequested) {
      if (createAssetId) {
        clearEntitySetupDraft(draftKey);
      }
      setStartAssetId(createAssetId);
      setCreating(true);
      clearCreateRequest();
    }
  }, [clearCreateRequest, createAssetId, createRequested, draftKey]);
  // The entity save and blank reference upload cannot be stopped, so the
  // exit waits for them rather than leaving a saved entity or orphan asset.
  const [setupBusy, setSetupBusy] = useState(false);

  const handleAdd = useCallback(() => setCreating(true), []);
  // Show one kind of reference, or all of them.
  const [kindFilter, setKindFilter] = useState<EntityKind | "all">("all");
  const handleKindFilter = useCallback(
    (_event: React.MouseEvent<HTMLElement>, next: EntityKind | "all" | null) => {
      if (next) {
        setKindFilter(next);
      }
    },
    []
  );
  const uniqueEntities = useMemo(() => {
    if (!entities) {
      return undefined;
    }
    const seen = new Set<string>();
    return entities.filter((entity) => {
      if (seen.has(entity.id)) {
        return false;
      }
      seen.add(entity.id);
      return true;
    });
  }, [entities]);

  const shown = useMemo(
    () =>
      kindFilter === "all"
        ? uniqueEntities
        : uniqueEntities?.filter((entity) => entity.kind === kindFilter),
    [uniqueEntities, kindFilter]
  );

  // Leaving without creating discards the draft.
  const handleBack = useCallback(() => {
    clearEntitySetupDraft(draftKey);
    setStartAssetId(null);
    setCreating(false);
  }, [draftKey]);

  const handleEdit = useCallback(
    (entity: Entity) => {
      openEntityTab(entity, projectId);
    },
    [projectId]
  );

  const handleRemove = useCallback(
    (entity: Entity) => {
      deleteEntity.mutate(entity.id);
    },
    [deleteEntity]
  );

  const content = useMemo(() => {
    if (isLoading) {
      return (
        <FlexRow align="center" justify="center" sx={{ p: SPACING.xl }}>
          <LoadingSpinner text={t("screens4_22.entities.loadingEntities")} />
        </FlexRow>
      );
    }
    if (!entities || entities.length === 0) {
      return (
        <EmptyState
          variant="empty"
          title={t("screens4_22.entities.emptyTitle")}
          description={t("screens4_22.entities.libraryEmptyDescription")}
          actionText={t("screens4_22.entities.addEntity")}
          onAction={handleAdd}
        />
      );
    }
    return (
      <AutoGrid
        minItemWidth={TILE_MIN_WIDTH}
        gap={SPACING.lg}
        // Two columns on a phone, as Home shows takes, instead of one
        // full-width picture per screen.
        sx={(tTheme) => ({
          width: "100%",
          [tTheme.breakpoints.down("sm")]: {
            gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
            gap: tTheme.spacing(SPACING.md)
          }
        })}
      >
        {(shown ?? []).map((entity) => (
          <ReferenceTile
            key={entity.id}
            entity={entity}
            onEdit={handleEdit}
            onRemove={handleRemove}
          />
        ))}
      </AutoGrid>
    );
  }, [isLoading, entities, shown, handleAdd, handleEdit, handleRemove, t]);

  if (creating) {
    return (
      <FlexColumn fullWidth fullHeight>
        <EditorButton
          variant="text"
          startIcon={<ArrowBackIcon />}
          onClick={handleBack}
          disabled={setupBusy}
          sx={{ alignSelf: "flex-start", ml: SPACING.xl, mt: SPACING.md }}
        >
          {t("screens4_22.entities.backToEntities")}
        </EditorButton>
        <EntitySetupHost
          key={`${draftKey}:${startAssetId ?? ""}`}
          draftKey={draftKey}
          initialAssetId={startAssetId ?? undefined}
          onFinish={() => {
            setStartAssetId(null);
            setCreating(false);
          }}
          onBusyChange={setSetupBusy}
        />
      </FlexColumn>
    );
  }

  return (
    <FlexColumn gap={isMobile ? SPACING.lg : SPACING.xl} sx={PROJECT_PAGE_CONTAINER_SX}>
      <ProjectPageHeader
        kicker={projectName}
        title={t("screens4_22.entities.entitiesLabel")}
        description={t("screens4_22.entities.librarySubtitle")}
        // The top bar already names the page on a phone, as on Documents.
        compactMobile={isMobile}
        actions={
          <EditorButton
            variant="contained"
            startIcon={<AddIcon />}
            onClick={handleAdd}
          >
            {t("screens4_22.entities.addEntity")}
          </EditorButton>
        }
      />

      {entities && entities.length > 0 && (
        <FlexRow sx={{ minWidth: 0 }}>
          <ToggleGroup
            segmented
            exclusive
            size="small"
            value={kindFilter}
            onChange={handleKindFilter}
            aria-label={t("simple_entry.filter.label")}
            // Five kinds can pass a narrow phone: the switch scrolls sideways.
            sx={{
              maxWidth: "100%",
              overflowX: "auto",
              scrollbarWidth: "none",
              "&::-webkit-scrollbar": { display: "none" },
              "& > *": { flexShrink: 0, whiteSpace: "nowrap" }
            }}
          >
            <ToggleOption value="all">{t("simple_entry.filter.all")}</ToggleOption>
            {ENTITY_KINDS.map((kind) => (
              <ToggleOption key={kind} value={kind}>
                {t(`simple_entry.referenceKinds.${kind}`)}
              </ToggleOption>
            ))}
          </ToggleGroup>
        </FlexRow>
      )}

      {content}
    </FlexColumn>
  );
};

export const EntityLibrary = memo(EntityLibraryInternal);
export default EntityLibrary;
