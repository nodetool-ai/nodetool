import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { Document, Page, pdfjs } from "react-pdf";
import { Asset } from "../../stores/ApiTypes";
import ErrorBanner from "../support/ErrorBanner";
import {
  FlexColumn,
  FlexRow,
  LoadingSpinner,
  NodeSlider,
  Text,
  ToolbarIconButton,
  SPACING
} from "../ui_primitives";
import { NavigateBeforeIcon as NavigateBefore, NavigateNextIcon as NavigateNext, ZoomInIcon as ZoomIn, ZoomOutIcon as ZoomOut, RestartAltIcon as RestartAlt } from "@nodetool-ai/ui/icons";
import { ActionButtonGroup } from "../ui_primitives";
import "./PDFViewer.css";

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url
).toString();

interface PDFViewerProps {
  asset?: Asset;
  url?: string;
}

const PDFViewer: React.FC<PDFViewerProps> = ({ asset, url }) => {
  const { t } = useTranslation();
  const [numPages, setNumPages] = useState<number | null>(null);
  const [pageNumber, setPageNumber] = useState<number>(1);
  const [loadError, setError] = useState<Error | null>(null);
  const [scale, setScale] = useState(1);

  const pdfUrl = asset?.get_url || url;

  React.useEffect(() => {
    setError(null);
  }, [pdfUrl]);

  const onDocumentLoadSuccess = React.useCallback(
    ({ numPages }: { numPages: number }) => {
      setError(null);
      setNumPages(numPages);
      setPageNumber(1);
    },
    []
  );

  const onDocumentLoadError = React.useCallback((error: Error) => {
    setError(error);
  }, []);

  const goToPrevPage = React.useCallback(() => {
    setPageNumber((prev) => Math.max(1, prev - 1));
  }, []);

  const goToNextPage = React.useCallback(() => {
    setPageNumber((prev) => Math.min(numPages || prev, prev + 1));
  }, [numPages]);

  const handleSliderChange = React.useCallback(
    (_event: Event, newValue: number | number[]) => {
      const actualPage = numPages ? numPages - (newValue as number) + 1 : 1;
      setPageNumber(actualPage);
    },
    [numPages]
  );

  const zoomIn = React.useCallback(() => {
    setScale((prev) => Math.min(prev + 0.2, 3));
  }, []);

  const zoomOut = React.useCallback(() => {
    setScale((prev) => Math.max(prev - 0.2, 0.2));
  }, []);

  const resetZoom = React.useCallback(() => {
    setScale(1);
  }, []);

  const pageComponent = React.useMemo(
    () => <Page pageNumber={pageNumber} scale={scale} />,
    [pageNumber, scale]
  );

  return (
    <FlexRow className="pdf-viewer nt-web-pdfviewer-936462-sx-1" fullWidth>
      <FlexColumn className="content-wrapper nt-web-pdfviewer-936462-sx-2" fullWidth fullHeight align="center">
        {asset?.content_type && (
          <Text size="small" className="content-type">
            {asset.content_type}
          </Text>
        )}
        <Document
          className="pdf-document"
          file={pdfUrl}
          onLoadSuccess={onDocumentLoadSuccess}
          onLoadError={onDocumentLoadError}
          loading={<LoadingSpinner />}
          error={
            <ErrorBanner
              report={{
                source: "operation-failure",
                summary: t("i18n-next35.pdfViewer.loadErrorSummary"),
                errorText: loadError?.message
              }}
            >
              {t("i18n-next35.pdfViewer.loadError")}
            </ErrorBanner>
          }
        >
          {pageComponent}
        </Document>
        <FlexRow className="page-controls nt-web-pdfviewer-936462-sx-3" align="center" gap={SPACING.xs}>
          <ToolbarIconButton
            icon={<NavigateBefore />}
            tooltip={t("i18n-next35.pdfViewer.previousPage")}
            onClick={goToPrevPage}
            disabled={pageNumber <= 1}
            size="small"
          />
          <Text>
            {t("i18n-next35.pdfViewer.pageOf", {
              page: pageNumber,
              total: numPages
            })}
          </Text>
          <ToolbarIconButton
            icon={<NavigateNext />}
            tooltip={t("i18n-next35.pdfViewer.nextPage")}
            onClick={goToNextPage}
            disabled={pageNumber >= (numPages || 1)}
            size="small"
          />
        </FlexRow>
      </FlexColumn>
      <ActionButtonGroup
        className="zoom-controls"
        spacing={0.25}
        aria-label={t("i18n-next35.pdfViewer.zoomControls")}
        nodrag={false}
      >
        <ToolbarIconButton
          icon={<ZoomIn fontSize="small" />}
          tooltip={t("i18n-next35.pdfViewer.zoomIn")}
          onClick={zoomIn}
          size="small"
        />
        <ToolbarIconButton
          icon={<ZoomOut fontSize="small" />}
          tooltip={t("i18n-next35.pdfViewer.zoomOut")}
          onClick={zoomOut}
          size="small"
        />
        <ToolbarIconButton
          icon={<RestartAlt fontSize="small" />}
          tooltip={t("i18n-next35.pdfViewer.resetZoom")}
          onClick={resetZoom}
          size="small"
        />
      </ActionButtonGroup>
      <FlexRow className="vertical-slider nt-web-pdfviewer-936462-sx-4" align="center">
        <NodeSlider
          value={numPages ? numPages - pageNumber + 1 : 1}
          onChange={handleSliderChange}
          min={1}
          max={numPages || 1}
          step={1}
          marks
          density="compact"
          orientation="vertical"
          aria-label={t("i18n-next35.pdfViewer.pageNavigationSlider")}
        />
      </FlexRow>
    </FlexRow>
  );
};

export default PDFViewer;
