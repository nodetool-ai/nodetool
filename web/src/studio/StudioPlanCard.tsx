/** @jsxImportSource @emotion/react */
/**
 * Inline Storyboard / Video Plan card inside the Studio Make thread.
 *
 * Shows the guided steps breadcrumb (Idea > Story > References > Look),
 * live shot frames from StoryboardStore, an inline format switcher, Look
 * controls (aspect ratio + style), and actions to open the full-screen
 * storyboard editor or assemble the timeline.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTheme } from "@mui/material/styles";
import { AutoAwesomeRoundedIcon, CheckRoundedIcon, EditOutlinedIcon, MovieRoundedIcon } from "@nodetool-ai/ui/icons";
import { AlertBanner, Box, Card, Chip, EditorButton, FlexColumn, FlexRow, MagicGenerationFill, ResponsiveImage, SPACING, StatusPill, Text, ToggleGroup, ToggleOption, Tooltip } from "../components/ui_primitives";
import { VIDEO_FORMATS, videoFormatById } from "../components/setup/video/formats";
import { useStoryboardStore } from "../editor_host/storyboard/StoryboardStore";
import { useStoryboardGenerationSubscriptions } from "../editor_host/storyboard/StoryboardGenerationStore";
import { useStoryboardServerSync } from "../editor_host/storyboard/useStoryboardServerSync";
import { useGenerateShot } from "../editor_host/storyboard/useGenerateShot";
import { useEntities } from "../serverState/useEntities";
import {
  STUDIO_ASPECTS,
  STUDIO_STYLES,
  type StudioAspect
} from "./studioMakeUtils";
import "./StudioPlanCard.css";

export interface StudioPlanCardProps {
  boardId: string;
  title: string;
  prompt: string;
  formatId: string;
  expectedShotCount: number;
  durationSec: number;
  directing: boolean;
  directError: string | null;
  assembling: boolean;
  /** When set, triggers directing once server sync finishes and the board has no shots. */
  autoDirectShotCount?: number;
  onAutoDirect?: (boardId: string, shotCount: number) => void;
  onEditIdea: (prompt: string) => void;
  onReplanFormat: (boardId: string, formatId: string) => void;
  onApplyLook: (boardId: string, aspectRatio: StudioAspect, styleId: string) => void;
  onOpenEditor: (boardId: string) => void;
  onAssembleTimeline: (boardId: string) => void;
}

const aspectCss = (aspectRatio: string): string =>
  aspectRatio.replace(":", " / ");

export const StudioPlanCard = ({
  boardId,
  title,
  prompt,
  formatId,
  expectedShotCount,
  durationSec,
  directing,
  directError,
  assembling,
  autoDirectShotCount,
  onAutoDirect,
  onEditIdea,
  onReplanFormat,
  onApplyLook,
  onOpenEditor,
  onAssembleTimeline
}: StudioPlanCardProps) => {
  const theme = useTheme();
  const lookRef = useRef<HTMLDivElement | null>(null);
  const autoDirectedRef = useRef(false);
  const loadState = useStoryboardServerSync(boardId);
  useStoryboardGenerationSubscriptions(boardId);
  const { generateKeyframe } = useGenerateShot();
  const entitiesQuery = useEntities();

  const board = useStoryboardStore((state) => state.boards[boardId]);
  const shots = board?.shots ?? [];
  const boardEntities = useMemo(() => {
    const ids = new Set(board?.entityIds ?? []);
    if (ids.size === 0) return [];
    return (entitiesQuery.data ?? []).filter((e) => ids.has(e.id));
  }, [board?.entityIds, entitiesQuery.data]);

  const [paintingAll, setPaintingAll] = useState(false);
  const [paintError, setPaintError] = useState<string | null>(null);

  const unpaintedShots = useMemo(
    () =>
      shots.filter(
        (s) => !s.keyframe && s.status !== "keyframe_generating"
      ),
    [shots]
  );

  const handleGenerateAllKeyframes = useCallback(async () => {
    if (paintingAll || unpaintedShots.length === 0) return;
    setPaintingAll(true);
    setPaintError(null);
    try {
      for (const shot of unpaintedShots) {
        await generateKeyframe(boardId, shot);
      }
    } catch (error) {
      setPaintError(error instanceof Error ? error.message : String(error));
    } finally {
      setPaintingAll(false);
    }
  }, [boardId, generateKeyframe, paintingAll, unpaintedShots]);

  useEffect(() => {
    if (
      loadState === "ready" &&
      autoDirectShotCount &&
      onAutoDirect &&
      !autoDirectedRef.current &&
      shots.length === 0
    ) {
      autoDirectedRef.current = true;
      onAutoDirect(boardId, autoDirectShotCount);
    }
  }, [autoDirectShotCount, boardId, loadState, onAutoDirect, shots.length]);
  const currentAspect = (board?.aspectRatio as StudioAspect | undefined) ?? "16:9";
  const currentStyleId =
    STUDIO_STYLES.find(
      (s) =>
        s.id === board?.style ||
        s.name.toLowerCase() === (board?.style ?? "").toLowerCase() ||
        s.promptCue === board?.style
    )?.id ?? "cinematic";

  const [storyOpen, setStoryOpen] = useState(false);
  const [pickedFormatId, setPickedFormatId] = useState<string>(formatId);
  const [pendingAspect, setPendingAspect] = useState<StudioAspect | null>(null);
  const [pendingStyle, setPendingStyle] = useState<string | null>(null);

  const activeFormat = videoFormatById(formatId) ?? VIDEO_FORMATS[1];
  const displayAspect = pendingAspect ?? currentAspect;
  const displayStyle = pendingStyle ?? currentStyleId;
  const hasLookChanges =
    (pendingAspect !== null && pendingAspect !== currentAspect) ||
    (pendingStyle !== null && pendingStyle !== currentStyleId);

  const shotCount = shots.length > 0 ? shots.length : expectedShotCount;
  const hasRenderedClips = shots.some((s) => s.status === "rendered");
  const isGeneratingStills = shots.some(
    (s) => s.status === "keyframe_generating"
  );

  const pillLabel = directing
    ? "Planning"
    : isGeneratingStills
      ? "Making pictures"
      : hasRenderedClips
        ? "Rendered"
        : "Plan ready";
  const pillTone = directing || isGeneratingStills
    ? ("rendering" as const)
    : hasRenderedClips
      ? ("done" as const)
      : ("neutral" as const);

  const frameSlots =
    shots.length > 0
      ? shots
      : Array.from({ length: expectedShotCount }, (_, i) => ({
          id: `placeholder-${i}`,
          keyframe: null,
          status: directing ? ("keyframe_generating" as const) : ("planned" as const)
        }));

  return (
    <Card
      variant="outlined"
      padding="none"
      sx={{ backgroundColor: theme.vars.palette.background.paper }} className="nt-web-studio-plan-card-1f3615-sx-1"
    >
      {/* Card header */}
      <FlexRow
        align="center"
        gap={SPACING.sm}
        className="nt-web-studio-plan-card-1f3615-sx-2"
      >
        <Text size="small" weight={600} truncate>
          {board?.title || title}
        </Text>
        <Text
          size="smaller"
          color="secondary"
          className="nt-web-studio-plan-card-1f3615-sx-3"
        >
          {shotCount} {shotCount === 1 ? "shot" : "shots"} · {durationSec} s ·{" "}
          {currentAspect}
        </Text>
        <StatusPill tone={pillTone}>{pillLabel}</StatusPill>
      </FlexRow>

      {/* Card body */}
      <FlexColumn gap={SPACING.md} padding={SPACING.md}>
        {/* Guided flow breadcrumb */}
        <FlexRow
          component="nav"
          aria-label="Steps"
          align="center"
          gap={SPACING.xs}
          wrap
        >
          {(
            [
              {
                key: "idea",
                label: "Idea",
                done: true,
                active: false,
                onClick: () => onEditIdea(prompt)
              },
              {
                key: "story",
                label: `Story · ${activeFormat.title}`,
                done: true,
                active: storyOpen,
                onClick: () => {
                  setPickedFormatId(formatId);
                  setStoryOpen((prev) => !prev);
                }
              },
              {
                key: "refs",
                label: "References",
                done: true,
                active: false,
                onClick: () => onOpenEditor(boardId)
              },
              {
                key: "look",
                label: "Look",
                done: hasRenderedClips && !hasLookChanges,
                active: !storyOpen && !hasRenderedClips,
                onClick: () =>
                  lookRef.current?.scrollIntoView?.({
                    behavior: "smooth",
                    block: "center"
                  })
              }
            ] as const
          ).map((step, index) => (
            <FlexRow key={step.key} align="center" gap={SPACING.xs}>
              {index > 0 && (
                <Text size="smaller" color="disabled" aria-hidden="true">
                  ›
                </Text>
              )}
              <Box
                component="button"
                type="button"
                onClick={step.onClick}
                aria-current={step.active ? "step" : undefined}
                sx={{ fontSize: theme.typography.caption.fontSize, fontWeight: step.active ? 500 : 400, backgroundColor: step.active
                    ? `color-mix(in srgb, ${theme.vars.palette.primary.main} 14%, transparent)`
                    : "transparent", color: step.active
                    ? theme.vars.palette.primary.main
                    : theme.vars.palette.text.secondary, "&:hover": {
                    backgroundColor: theme.vars.palette.action.hover,
                    color: theme.vars.palette.text.primary
                  } }} className="nt-web-studio-plan-card-1f3615-sx-4"
              >
                {step.done && <CheckRoundedIcon className="nt-web-studio-plan-card-1f3615-sx-5" />}
                {step.label}
              </Box>
            </FlexRow>
          ))}
        </FlexRow>

        {/* Expandable Story / Format picker */}
        {storyOpen && (
          <FlexColumn
            gap={SPACING.sm}
            sx={{ borderTop: `1px solid ${theme.vars.palette.divider}` }} className="nt-web-studio-plan-card-1f3615-sx-6"
          >
            <FlexRow align="center" justify="space-between">
              <Text
                size="smaller"
                color="secondary"
                sx={{ fontFamily: "var(--font-mono)" }} className="nt-web-studio-plan-card-1f3615-sx-7"
              >
                Story · format
              </Text>
              <EditorButton
                size="small"
                variant="text"
                onClick={() => setStoryOpen(false)}
              >
                Close
              </EditorButton>
            </FlexRow>

            <Box
              className="nt-web-studio-plan-card-1f3615-sx-8"
            >
              {VIDEO_FORMATS.map((fmt) => {
                const selected = pickedFormatId === fmt.id;
                return (
                  <Box
                    key={fmt.id}
                    component="button"
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setPickedFormatId(fmt.id)}
                    sx={{ border: `1px solid ${
                        selected
                          ? theme.vars.palette.primary.main
                          : theme.vars.palette.divider
                      }`, backgroundColor: selected
                        ? `color-mix(in srgb, ${theme.vars.palette.primary.main} 12%, transparent)`
                        : theme.vars.palette.background.paper, "&:hover": {
                        borderColor: theme.vars.palette.primary.main
                      } }} className="nt-web-studio-plan-card-1f3615-sx-9"
                  >
                    <Text size="small" weight={600}>
                      {fmt.title}
                    </Text>
                    <Text
                      size="smaller"
                      color="secondary"
                      sx={{ fontFamily: "var(--font-mono)" }}
                    >
                      {Math.round(fmt.durationMs / 1000)} s · {fmt.aspectRatio}{" "}
                      · {Math.min(8, fmt.beatCount)} shots
                    </Text>
                    <Text size="smaller" color="secondary">
                      {fmt.description}
                    </Text>
                  </Box>
                );
              })}
            </Box>

            <FlexRow align="center" gap={SPACING.sm} wrap>
              <EditorButton
                size="small"
                variant="contained"
                disabled={directing || pickedFormatId === formatId}
                onClick={() => {
                  setStoryOpen(false);
                  onReplanFormat(boardId, pickedFormatId);
                }}
              >
                Re-plan as {videoFormatById(pickedFormatId)?.title ?? "format"}
              </EditorButton>
              <Text size="smaller" color="secondary">
                Re-directs the storyboard shots for this format.
              </Text>
            </FlexRow>
          </FlexColumn>
        )}

        {directError && (
          <AlertBanner severity="error">{directError}</AlertBanner>
        )}
        {paintError && (
          <AlertBanner severity="error" onClose={() => setPaintError(null)}>
            {paintError}
          </AlertBanner>
        )}

        {/* Shots filmstrip */}
        <Box
          sx={{ gridTemplateColumns: `repeat(${Math.min(frameSlots.length, 8)}, minmax(0, 1fr))` }} className="nt-web-studio-plan-card-1f3615-sx-10"
        >
          {frameSlots.map((shot, index) => {
            const generating =
              directing || shot.status === "keyframe_generating";
            const actionText =
              "action" in shot && typeof shot.action === "string"
                ? shot.action
                : "";
            const button = (
              <Box
                key={shot.id}
                component="button"
                type="button"
                onClick={() => onOpenEditor(boardId)}
                aria-label={`Open shot ${index + 1} in the editor`}
                sx={{ aspectRatio: aspectCss(currentAspect), border: shot.keyframe
                    ? 0
                    : `1px dashed ${theme.vars.palette.divider}`, backgroundColor: theme.vars.palette.action.hover }} className="nt-web-studio-plan-card-1f3615-sx-11"
              >
                {shot.keyframe ? (
                  <ResponsiveImage
                    locator={shot.keyframe}
                    alt={`Shot ${index + 1}`}
                    className="nt-web-studio-plan-card-1f3615-sx-12"
                  />
                ) : null}
                {generating && <MagicGenerationFill />}
                <Box
                  component="span"
                  sx={{ backgroundColor:
                      theme.vars.palette.c_scrim ??
                      theme.vars.palette.common.black, color: theme.vars.palette.common.white, fontFamily: "var(--font-mono)", fontSize: theme.typography.caption.fontSize }} className="nt-web-studio-plan-card-1f3615-sx-13"
                >
                  {index + 1}
                </Box>
              </Box>
            );
            return actionText ? (
              <Tooltip key={shot.id} title={`Shot ${index + 1}: ${actionText}`}>
                {button}
              </Tooltip>
            ) : (
              button
            );
          })}
        </Box>

        {/* References section */}
        {boardEntities.length > 0 && (
          <FlexColumn
            gap={SPACING.sm}
            sx={{ borderTop: `1px solid ${theme.vars.palette.divider}` }} className="nt-web-studio-plan-card-1f3615-sx-6"
          >
            <Text
              size="smaller"
              color="secondary"
              sx={{ fontFamily: "var(--font-mono)" }} className="nt-web-studio-plan-card-1f3615-sx-7"
            >
              References
            </Text>
            <FlexRow gap={SPACING.sm} wrap>
              {boardEntities.map((entity) => {
                const refImage = entity.reference_images?.[0] ?? null;
                return (
                  <Box
                    key={entity.id}
                    component="button"
                    type="button"
                    onClick={() => onOpenEditor(boardId)}
                    sx={{ border: `1px solid ${theme.vars.palette.divider}`, "&:hover": {
                        borderColor: theme.vars.palette.primary.main
                      } }} className="nt-web-studio-plan-card-1f3615-sx-14"
                  >
                    <Box
                      sx={{ backgroundColor: theme.vars.palette.action.hover }} className="nt-web-studio-plan-card-1f3615-sx-15"
                    >
                      {refImage ? (
                        <ResponsiveImage
                          locator={refImage}
                          alt={entity.name}
                          className="nt-web-studio-plan-card-1f3615-sx-12"
                        />
                      ) : null}
                    </Box>
                    <FlexColumn>
                      <Text size="small" weight={500}>
                        {entity.name}
                      </Text>
                      <Text size="smaller" color="secondary">
                        {entity.kind}
                      </Text>
                    </FlexColumn>
                  </Box>
                );
              })}
            </FlexRow>
          </FlexColumn>
        )}

        {/* Look section */}
        <FlexColumn
          ref={lookRef}
          gap={SPACING.sm}
          sx={{ borderTop: `1px solid ${theme.vars.palette.divider}` }} className="nt-web-studio-plan-card-1f3615-sx-6"
        >
          <Text
            size="smaller"
            color="secondary"
            sx={{ fontFamily: "var(--font-mono)" }} className="nt-web-studio-plan-card-1f3615-sx-7"
          >
            Look
          </Text>
          <FlexRow align="center" gap={SPACING.sm} wrap>
            <ToggleGroup
              segmented
              exclusive
              value={displayAspect}
              aria-label="Aspect ratio"
              onChange={(_, value: StudioAspect | null) => {
                if (value) {
                  setPendingAspect(value === currentAspect ? null : value);
                }
              }}
            >
              {STUDIO_ASPECTS.map((aspect) => (
                <ToggleOption key={aspect} value={aspect} disabled={directing}>
                  {aspect}
                </ToggleOption>
              ))}
            </ToggleGroup>

            {STUDIO_STYLES.map((style) => {
              const pressed = displayStyle === style.id;
              return (
                <Chip
                  key={style.id}
                  compact
                  clickable
                  disabled={directing}
                  color={pressed ? "primary" : "default"}
                  variant={pressed ? "filled" : "outlined"}
                  label={style.name}
                  onClick={() =>
                    setPendingStyle(
                      style.id === currentStyleId ? null : style.id
                    )
                  }
                />
              );
            })}
          </FlexRow>

          {hasLookChanges && (
            <AlertBanner
              severity="warning"
              action={
                <FlexRow gap={SPACING.xs}>
                  <EditorButton
                    size="small"
                    variant="text"
                    onClick={() => {
                      setPendingAspect(null);
                      setPendingStyle(null);
                    }}
                  >
                    Undo
                  </EditorButton>
                  <EditorButton
                    size="small"
                    variant="contained"
                    disabled={directing}
                    onClick={() => {
                      const nextA = displayAspect;
                      const nextS = displayStyle;
                      setPendingAspect(null);
                      setPendingStyle(null);
                      onApplyLook(boardId, nextA, nextS);
                    }}
                  >
                    Apply look
                  </EditorButton>
                </FlexRow>
              }
            >
              New look picked. Nothing changes until you apply it.
            </AlertBanner>
          )}
        </FlexColumn>
      </FlexColumn>

      {/* Card footer actions */}
      <FlexRow
        align="center"
        gap={SPACING.sm}
        wrap
        sx={{ borderTop: `1px solid ${theme.vars.palette.divider}` }} className="nt-web-studio-plan-card-1f3615-sx-16"
      >
        {unpaintedShots.length > 0 && (
          <EditorButton
            size="small"
            variant="contained"
            startIcon={<AutoAwesomeRoundedIcon />}
            disabled={directing || hasLookChanges || isGeneratingStills}
            loading={paintingAll || isGeneratingStills}
            onClick={() => void handleGenerateAllKeyframes()}
          >
            Generate {unpaintedShots.length}{" "}
            {unpaintedShots.length === 1 ? "picture" : "pictures"}
          </EditorButton>
        )}
        <EditorButton
          size="small"
          variant={unpaintedShots.length > 0 ? "outlined" : "contained"}
          color={unpaintedShots.length > 0 ? "inherit" : "primary"}
          startIcon={<EditOutlinedIcon />}
          disabled={directing}
          onClick={() => onOpenEditor(boardId)}
          sx={
            unpaintedShots.length > 0
              ? {
                  borderColor: theme.vars.palette.divider,
                  color: theme.vars.palette.text.primary
                }
              : undefined
          }
        >
          Edit the shots
        </EditorButton>
        <EditorButton
          size="small"
          variant="outlined"
          color="inherit"
          startIcon={<MovieRoundedIcon />}
          disabled={directing || hasLookChanges || shots.length === 0}
          loading={assembling}
          onClick={() => onAssembleTimeline(boardId)}
          sx={{
            borderColor: theme.vars.palette.divider,
            color: theme.vars.palette.text.primary
          }}
        >
          Open in timeline
        </EditorButton>
        <Text size="smaller" color="secondary">
          Or reply to change the plan.
        </Text>
      </FlexRow>
    </Card>
  );
};

export default StudioPlanCard;
