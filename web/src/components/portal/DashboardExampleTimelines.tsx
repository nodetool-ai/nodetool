/** @jsxImportSource @emotion/react */
import { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import type { ExampleTimelineSummary } from "@nodetool-ai/protocol/api-schemas/timeline.js";
import { useExampleTimelines, useInstallExampleTimeline } from "../../hooks/useTimelineSequence";
import { useResolvedMediaUri } from "../../hooks/useResolvedMediaUri";
import { useNotificationStore } from "../../stores/NotificationStore";
import { creationProjectId, useWorkspaceTabsStore } from "../../stores/WorkspaceTabsStore";
import useOnboardingStore from "../../stores/OnboardingStore";
import { AutoGrid, EditorButton, EmptyState, LoadingSpinner, VideoPlayer } from "../ui_primitives";
import { NO_EXAMPLE_NEEDS } from "../../utils/exampleNeeds";
import { DashboardSectionHeader, useSectionWrap } from "./dashboardChrome";
import ExampleNeedsPill from "./ExampleNeedsPill";
import "./DashboardExampleTimelines.css";

interface TimelineCardProps {
  timeline: ExampleTimelineSummary;
  installing: boolean;
  onInstall: (timeline: ExampleTimelineSummary) => void;
}

const TimelineCard = memo(function TimelineCard({ timeline, installing, onInstall }: TimelineCardProps) {
  const { t } = useTranslation();
  const poster = useResolvedMediaUri(timeline.posterUri);
  return (
    <article className="timeline-card">
      <div className="timeline-preview">
        <VideoPlayer locator={timeline.videoUri} poster={poster} label={t("pass3_17.timelines.previewLabel", { name: timeline.name })} prominentPlay />
      </div>
      <div className="timeline-body">
        <span className="timeline-name">{timeline.name}</span>
        <span className="timeline-description">{timeline.description}</span>
        <ExampleNeedsPill needs={NO_EXAMPLE_NEEDS} />
        <span className="timeline-meta">{t("pass3_17.timelines.metadata", { seconds: Math.round(timeline.durationMs / 1000), count: timeline.clipCount, fps: timeline.fps })}</span>
        <EditorButton
          variant="contained"
          density="compact"
          loading={installing}
          onClick={() => onInstall(timeline)}
          className="nt-web-dashboard-example-timelines-b964d9-sx-1"
        >
          {installing ? t("pass3_17.timelines.adding") : t("pass3_17.timelines.install")}
        </EditorButton>
      </div>
    </article>
  );
});

const DashboardExampleTimelines = () => {
  const { t } = useTranslation();
  const sectionWrap = useSectionWrap();
  const navigate = useNavigate();
  const openTab = useWorkspaceTabsStore((state) => state.openTab);
  const addNotification = useNotificationStore((state) => state.addNotification);
  const { data, isLoading, isError, refetch } = useExampleTimelines();
  const install = useInstallExampleTimeline();

  const handleInstall = useCallback((timeline: ExampleTimelineSummary) => {
    if (install.isPending) return;
    install.mutate({ slug: timeline.slug, projectId: creationProjectId() }, {
      onSuccess: (created) => {
        openTab({ type: "timeline", ref: created.id, mode: "view", title: created.name, projectId: created.projectId });
        navigate("/workspace");
        useOnboardingStore.getState().markStep("keep-creating");
      },
      onError: (error) => {
        addNotification({ type: "error", alert: true, content: t("pass3_17.timelines.addError", { name: timeline.name, error: error.message }) });
      }
    });
  }, [addNotification, install, navigate, openTab, t]);

  const timelines = data ?? [];
  return (
    <section className="nt-web-dashboard-example-timelines-b964d9-styles" aria-label={t("pass3_17.timelines.ariaLabel")}>
      <div css={sectionWrap}>
        <DashboardSectionHeader title={t("pass3_17.timelines.sectionTitle")} count={t("pass3_17.timelines.count", { count: timelines.length })} />
        <p className="timeline-lede">{t("pass3_17.timelines.lede")}</p>
        {isLoading ? (
          <div className="timeline-state"><LoadingSpinner size="medium" text={t("pass3_17.timelines.loading")} /></div>
        ) : isError ? (
          <div className="timeline-state"><EmptyState variant="error" title={t("pass3_17.timelines.loadErrorTitle")} description={t("pass3_17.common.tryAgain")} actionText={t("pass3_17.common.retry")} onAction={() => refetch()} /></div>
        ) : timelines.length === 0 ? (
          <div className="timeline-state"><EmptyState variant="no-data" title={t("pass3_17.timelines.emptyTitle")} description={t("pass3_17.timelines.emptyDescription")} /></div>
        ) : (
          <AutoGrid minItemWidth={360} fill="fit">
            {timelines.map((timeline) => (
              <TimelineCard key={timeline.slug} timeline={timeline} installing={install.isPending && install.variables?.slug === timeline.slug} onInstall={handleInstall} />
            ))}
          </AutoGrid>
        )}
      </div>
    </section>
  );
};

export default memo(DashboardExampleTimelines);
