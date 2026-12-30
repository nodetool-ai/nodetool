import { Component } from "react";
import type { ReactNode, ErrorInfo } from "react";
import { type TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { EditorButton, Text, Box } from "./ui_primitives";
import ReportBugButton from "./support/ReportBugButton";
import "./SearchErrorBoundary.css";

interface SearchErrorBoundaryState {
  hasError: boolean;
  error?: Error;
}

interface SearchErrorBoundaryProps {
  children: ReactNode;
  fallbackTitle?: string;
  onRetry?: () => void;
}

class SearchErrorBoundary extends Component<
  SearchErrorBoundaryProps & { t: TFunction },
  SearchErrorBoundaryState
> {
  constructor(props: SearchErrorBoundaryProps & { t: TFunction }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error): SearchErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("Search component error:", error, errorInfo);
  }

  handleRetry = () => {
    this.setState({ hasError: false, error: undefined });
    this.props.onRetry?.();
  };

  render() {
    if (this.state.hasError) {
      return (
        <Box className="search-error-boundary">
          <Text size="normal" weight={600} className="error-title">
            {this.props.fallbackTitle || this.props.t("i18n-next89.searchErrorBoundary.errorTitle")}
          </Text>
          <Text size="small" className="error-message">
            {this.props.t("i18n-next89.searchErrorBoundary.errorDescription")}
          </Text>
          <EditorButton
            variant="contained"
            onClick={this.handleRetry}
            className="retry-button"
            density="normal"
          >
            {this.props.t("i18n-next89.searchErrorBoundary.retry")}
          </EditorButton>
          <ReportBugButton
            label={this.props.t("i18n-next89.searchErrorBoundary.reportBug")}
            context={{
              source: "panel-crash",
              summary:
                this.props.fallbackTitle ||
                this.props.t("i18n-next89.searchErrorBoundary.errorTitle"),
              errorText: this.state.error?.message,
              stackTrace: this.state.error?.stack
            }}
          />
        </Box>
      );
    }

    return this.props.children;
  }
}

function SearchErrorBoundaryWithTranslation(props: SearchErrorBoundaryProps) {
  const { t } = useTranslation();
  return <SearchErrorBoundary {...props} t={t} />;
}

export default SearchErrorBoundaryWithTranslation;
