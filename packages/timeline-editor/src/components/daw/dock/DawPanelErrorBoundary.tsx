import React from "react";
import { useTranslation } from "react-i18next";
import { FlexColumn, SPACING, Text } from "@nodetool-ai/ui";
import { useOptionalTimelineInstance } from "../../../stores/TimelineInstance.js";
import "../../../styles/dawWorkspace.css";

interface DawPanelErrorBoundaryProps {
  panelName?: string;
  children: React.ReactNode;
}

interface DawPanelErrorBoundaryState {
  hasError: boolean;
  error?: Error;
}

function DawPanelFailure({ panel, error }: { panel: string; error?: Error }): React.ReactElement {
  const { t } = useTranslation();
  const ReportBugButton = useOptionalTimelineInstance()?.services.ReportBugButton;
  const panelLabel = panel || t("batch2_10.panelError.panel");
  const summary = t("batch2_10.panelError.failedToRender", { panel: panelLabel });

  return (
    <FlexColumn align="center" justify="center" gap={SPACING.sm} className="nt-timeline-daw-error-boundary">
      <Text size="small" component="div">{summary}</Text>
      {ReportBugButton ? (
        <ReportBugButton
          context={{
            source: "panel-crash",
            summary,
            errorText: error?.message ?? "",
            nodeDetail: error?.stack ?? ""
          }}
        />
      ) : null}
    </FlexColumn>
  );
}

export class DawPanelErrorBoundary extends React.Component<
  DawPanelErrorBoundaryProps,
  DawPanelErrorBoundaryState
> {
  constructor(props: DawPanelErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error): Partial<DawPanelErrorBoundaryState> {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    console.error("Panel crashed:", error, errorInfo);
  }

  render(): React.ReactNode {
    if (this.state.hasError) {
      return <DawPanelFailure panel={this.props.panelName ?? ""} error={this.state.error} />;
    }
    return this.props.children;
  }
}
