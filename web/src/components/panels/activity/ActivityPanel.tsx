/** @jsxImportSource @emotion/react */
import { memo, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import ClearAllIcon from "@mui/icons-material/ClearAll";
import {
  AutoGrid,
  Box,
  Chip,
  EmptyState,
  FlexColumn,
  FlexRow,
  LoadingSpinner,
  ScrollArea,
  SectionHeader,
  ToggleGroup,
  ToggleOption,
  ToolbarIconButton,
  SPACING
} from "../../ui_primitives";
import { useRunningJobs } from "../../../hooks/useRunningJobs";
import {
  useGenerationActivityStore,
  type GenerationActivity
} from "../../../stores/GenerationActivityStore";
import useTraceStore, { type RunInspectionView } from "../../../stores/TraceStore";
import JobItem from "../jobs/JobItem";
import GenerationTile from "../generations/GenerationTile";
import TracePanel from "../TracePanel";
import {
  countActivity,
  filterGenerations,
  filterJobs,
  orderJobs,
  type ActivityFilter
} from "./activityItems";

/** Narrowest run row before the list drops a column. */
const ROW_MIN_WIDTH = 360;
/** Narrowest generation tile before the grid drops a column. */
const TILE_MIN_WIDTH = 168;

/** Running first, oldest of those first; then finished, newest first. */
export const orderGenerations = (
  generations: GenerationActivity[]
): GenerationActivity[] => {
  const running = generations
    .filter((generation) => generation.status === "generating")
    .sort((a, b) => a.startedAt - b.startedAt);
  const finished = generations
    .filter((generation) => generation.status !== "generating")
    .sort(
      (a, b) => (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt)
    );
  return [...running, ...finished];
};

/** One clock for every running tile, ticking only while one runs. */
const useNow = (active: boolean): number => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) {
      return;
    }
    setNow(Date.now());
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [active]);
  return now;
};

const FILTERS: { id: ActivityFilter; color?: "error" }[] = [
  { id: "all" },
  { id: "running" },
  { id: "failed", color: "error" }
];

export interface ActivityPanelProps {
  /** The active workflow tab, so the run details follow it. */
  workflowId: string | null;
}

/**
 * The bottom panel's one view for work in progress and done: workflow runs
 * and image, video and audio generations in one list, with the selected
 * run's logs and trace beside it. It replaced the Logs, Queue, Generations
 * and Trace tabs (UX study 26, study-26-I1).
 */
const ActivityPanel = memo(function ActivityPanel({
  workflowId
}: ActivityPanelProps) {
  const { t } = useTranslation();
  const { data: jobs, isLoading } = useRunningJobs();
  const generationMap = useGenerationActivityStore((state) => state.generations);
  const clearFinished = useGenerationActivityStore(
    (state) => state.clearFinished
  );
  const view = useTraceStore((state) => state.view);
  const setView = useTraceStore((state) => state.setView);
  const [filter, setFilter] = useState<ActivityFilter>("all");

  const allJobs = useMemo(() => orderJobs(jobs ?? []), [jobs]);
  const allGenerations = useMemo(
    () => orderGenerations(Object.values(generationMap)),
    [generationMap]
  );
  const counts = useMemo(
    () => countActivity(allJobs, allGenerations),
    [allJobs, allGenerations]
  );

  // A filter whose last item left the list falls back to everything.
  const activeFilter = counts[filter] > 0 ? filter : "all";
  const visibleJobs = filterJobs(allJobs, activeFilter);
  const visibleGenerations = filterGenerations(allGenerations, activeFilter);
  const hasFinishedGenerations = allGenerations.some(
    (generation) => generation.status !== "generating"
  );
  const now = useNow(
    allGenerations.some((generation) => generation.status === "generating")
  );

  return (
    <FlexColumn
      className="activity-panel"
      fullWidth
      fullHeight
      sx={{ overflow: "hidden" }}
    >
      <FlexRow
        sx={{ flex: 1, minHeight: 0, flexWrap: "wrap", alignItems: "stretch" }}
      >
        <FlexColumn
          component="section"
          aria-label={t("i18n-next31.panels.activity.listLabel")}
          gap={SPACING.sm}
          sx={{
            flex: "1 1 360px",
            minWidth: 0,
            minHeight: 0,
            height: "100%",
            px: SPACING.lg,
            pt: SPACING.sm,
            borderRight: 1,
            borderColor: "divider"
          }}
        >
          {counts.all > 0 && (
            <FlexRow gap={SPACING.xs} sx={{ alignItems: "center" }}>
            <FlexRow
              gap={SPACING.xs}
              role="group"
              aria-label={t("i18n-next31.panels.activity.filterLabel")}
              sx={{ flex: 1, flexWrap: "wrap" }}
            >
              {FILTERS.filter(
                (item) => item.id === "all" || counts[item.id] > 0
              ).map((item) => (
                <Chip
                  key={item.id}
                  compact
                  color={item.color}
                  active={activeFilter === item.id}
                  label={`${t(`i18n-next31.panels.activity.filter.${item.id}`)} ${counts[item.id]}`}
                  onClick={() => setFilter(item.id)}
                />
              ))}
            </FlexRow>
            {hasFinishedGenerations && (
              <ToolbarIconButton
                icon={<ClearAllIcon fontSize="inherit" />}
                tooltip={t("generations.clearFinished")}
                ariaLabel={t("generations.clearFinished")}
                onClick={clearFinished}
              />
            )}
            </FlexRow>
          )}
          <ScrollArea sx={{ flex: 1, minHeight: 0, pb: SPACING.md }}>
            {isLoading && allGenerations.length === 0 ? (
              <FlexColumn align="center" justify="center" sx={{ py: SPACING.xl }}>
                <LoadingSpinner size="small" />
              </FlexColumn>
            ) : counts.all === 0 ? (
              <EmptyState
                size="small"
                title={t("i18n-next31.panels.activity.emptyTitle")}
                description={t("i18n-next31.panels.activity.emptyDescription")}
              />
            ) : (
              <FlexColumn gap={SPACING.md}>
                {visibleJobs.length > 0 && (
                  <FlexColumn gap={SPACING.xs}>
                    <SectionHeader
                      size="small"
                      title={t("i18n-next31.panels.activity.runs")}
                    />
                    <AutoGrid
                      minItemWidth={ROW_MIN_WIDTH}
                      gap={SPACING.xs}
                      role="list"
                      aria-label={t("i18n-next31.panels.activity.runs")}
                    >
                      {visibleJobs.map((job) => (
                        <Box key={job.id} role="listitem" sx={{ minWidth: 0 }}>
                          <JobItem job={job} />
                        </Box>
                      ))}
                    </AutoGrid>
                  </FlexColumn>
                )}
                {visibleGenerations.length > 0 && (
                  <FlexColumn gap={SPACING.xs}>
                    <SectionHeader
                      size="small"
                      title={t("i18n-next31.panels.activity.media")}
                    />
                    <AutoGrid
                      minItemWidth={TILE_MIN_WIDTH}
                      gap={SPACING.sm}
                      role="list"
                      aria-label={t("i18n-next31.panels.activity.media")}
                    >
                      {visibleGenerations.map((generation) => (
                        <Box
                          key={generation.id}
                          role="listitem"
                          sx={{ minWidth: 0 }}
                        >
                          <GenerationTile generation={generation} now={now} />
                        </Box>
                      ))}
                    </AutoGrid>
                  </FlexColumn>
                )}
              </FlexColumn>
            )}
          </ScrollArea>
        </FlexColumn>

        <FlexColumn
          component="section"
          aria-label={t("i18n-next31.panels.activity.details")}
          sx={{ flex: "1.4 1 420px", minWidth: 0, minHeight: 0, height: "100%" }}
        >
          <FlexRow
            gap={SPACING.sm}
            sx={{ alignItems: "center", px: SPACING.lg, pt: SPACING.sm }}
          >
            <SectionHeader
              size="small"
              title={t("i18n-next31.panels.activity.details")}
              sx={{ flex: 1 }}
            />
            <ToggleGroup
              size="small"
              exclusive
              value={view}
              onChange={(_, next: RunInspectionView | null) => {
                if (next) {
                  setView(next);
                }
              }}
              aria-label={t("i18n-next31.panels.activity.details")}
            >
              <ToggleOption value="logs">
                {t("i18n-next31.panels.view.logs")}
              </ToggleOption>
              <ToggleOption value="trace">
                {t("i18n-next31.panels.view.trace")}
              </ToggleOption>
            </ToggleGroup>
          </FlexRow>
          <TracePanel view={view} workflowId={workflowId} />
        </FlexColumn>
      </FlexRow>
    </FlexColumn>
  );
});

ActivityPanel.displayName = "ActivityPanel";

export default ActivityPanel;
