import { useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import TimelineSurface from "../../../components/workspace/TimelineSurface";
import {
  EditorButton,
  EmptyState,
  FlexColumn,
  FlexRow,
  SPACING
} from "../../../components/ui_primitives";
import "./TimelineRoute.css";

export default function TimelineRoute() {
  const { t } = useTranslation();
  const { sequenceId } = useParams<{ sequenceId: string }>();
  const [params, setParams] = useSearchParams();
  if (!sequenceId) {
    return (
      <EmptyState variant="error" title={t("screen_timeline.route.notFound")} />
    );
  }
  const mode = params.get("mode") === "edit" ? "edit" : "view";
  const changeMode = (next: "view" | "edit") => {
    const updated = new URLSearchParams(params);
    updated.set("mode", next);
    setParams(updated);
  };
  return (
    <FlexColumn gap={0} fullHeight>
      <FlexRow gap={SPACING.sm} padding={SPACING.md}>
        <EditorButton
          onClick={() => changeMode("view")}
          aria-pressed={mode === "view"}
        >
          {t("screen_timeline.route.view")}
        </EditorButton>
        <EditorButton
          onClick={() => changeMode("edit")}
          aria-pressed={mode === "edit"}
        >
          {t("screen_timeline.route.edit")}
        </EditorButton>
      </FlexRow>
      <FlexColumn gap={0} className="nt-web-timeline-route-716bd7-sx-1">
        <TimelineSurface refId={sequenceId} mode={mode} active />
      </FlexColumn>
    </FlexColumn>
  );
}
