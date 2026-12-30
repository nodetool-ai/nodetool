/**
 * SketchEditorPage
 *
 * Top-level page shell for the standalone Image Editor at `/sketch/:documentId`.
 * Reads the route param and delegates document loading + editor mounting to
 * `StandaloneSketchEditor` (shared with the embedded workspace image tab).
 */

import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router-dom";

import { EmptyState, FlexColumn } from "../../../components/ui_primitives";
import StandaloneSketchEditor from "./StandaloneSketchEditor";
import "./SketchEditorPage.css";

const SketchEditorPage: React.FC = memo(function SketchEditorPage() {
  const { t } = useTranslation();
  const { documentId } = useParams<{ documentId: string }>();

  if (!documentId) {
    return (
      <FlexColumn
        align="center"
        justify="center"
        className="nt-web-sketch-editor-page-d63e28-sx-1"
      >
        <EmptyState
          variant="error"
          title={t("screen_sketch.page.noDocumentId")}
          description={t("screen_sketch.page.documentIdRequired")}
        />
      </FlexColumn>
    );
  }

  return <StandaloneSketchEditor documentId={documentId} />;
});

SketchEditorPage.displayName = "SketchEditorPage";

export default SketchEditorPage;
