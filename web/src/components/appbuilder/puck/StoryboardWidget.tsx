/** @jsxImportSource @emotion/react */
/**
 * Shows a storyboard an operation produced as shot cards, read only, with a
 * link to the full editor. {@link StoryboardPreviewWidget} plays the board.
 *
 * The bound value is the storyboard id, or a `{ type: "storyboard", id }` ref.
 * Without this widget the id lands in an app as an opaque JSON value.
 */
import React, { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { editorHostKey } from "@nodetool-ai/editor-kit/host";
import { createStoryboardInstance, StoryboardProvider } from "@nodetool-ai/storyboard-editor/store";

import { useStoryboardStore } from "../../../editor_host/storyboard/StoryboardStore";
import { useWebEditorHost } from "../../../editor_host/webEditorHost";
import DocumentLoadStatus from "../../workspace/DocumentLoadStatus";
import {
  Box,
  Caption,
  EditorButton,
  FlexColumn,
  LoadingSpinner,
  BORDER_RADIUS,
  SPACING
} from "../../ui_primitives";
import { useStoryboardServerSync } from "../../../editor_host/storyboard/useStoryboardServerSync";
import { isString } from "../../../utils/typePredicates";
import { AppEvent } from "../types";
import { useWidgetRuntime } from "./useWidgetRuntime";

const LazyStoryboardBoard = React.lazy(
  () => import("../../../editor_host/storyboard/StoryboardBoard")
);

interface StoryboardWidgetProps {
  id: string;
  binding?: string;
  events?: AppEvent[];
  disabled?: boolean;
  height?: number;
  placeholder?: string;
}

/** The storyboard id in a bound value: a plain id or a storyboard ref. */
export const getStoryboardId = (value: unknown): string | null => {
  const bound = Array.isArray(value) ? value[value.length - 1] : value;
  if (isString(bound)) {
    return bound.trim() || null;
  }
  if (typeof bound === "object" && bound !== null) {
    const { type, id } = bound as { type?: unknown; id?: unknown };
    if (type === "storyboard" && isString(id) && id) {
      return id;
    }
  }
  return null;
};

interface BoardLoaderProps {
  boardId: string;
  children: React.ReactNode;
}

/** A published preview must neither read nor replace an open editor's draft. */
export const ReadOnlyBoardLoader: React.FC<BoardLoaderProps> = (props) => {
  const key = editorHostKey(useWebEditorHost(), props.boardId);
  const view = useMemo(() => ({ key, instance: createStoryboardInstance() }), [key]);
  return (
    <StoryboardProvider instance={view.instance}>
      <LoadBoard key={view.key} {...props} />
    </StoryboardProvider>
  );
};

const LoadBoard: React.FC<BoardLoaderProps> = ({ boardId, children }) => {
  const { t } = useTranslation();
  const ensureBoard = useStoryboardStore((state) => state.ensureBoard);
  useEffect(() => {
    ensureBoard(boardId);
  }, [ensureBoard, boardId]);
  const [retryToken, setRetryToken] = useState(0);
  const loadState = useStoryboardServerSync(boardId, retryToken, {
    readOnly: true
  });

  if (loadState !== "ready") {
    return (
      <DocumentLoadStatus
        state={loadState}
        label={t("i18n-next53.appBuilder.storyboard.label")}
        onRetry={() => setRetryToken((value) => value + 1)}
      />
    );
  }
  return <>{children}</>;
};

const BoardView: React.FC<{ boardId: string; height: number }> = ({
  boardId,
  height
}) => {
  const { t } = useTranslation();
  return (
    <ReadOnlyBoardLoader boardId={boardId}>
    <Box
      sx={{
        height,
        overflow: "auto",
        border: "1px solid",
        borderColor: "divider",
        borderRadius: BORDER_RADIUS.md
      }}
    >
      <React.Suspense
        fallback={<LoadingSpinner size="small" text={t("i18n-next53.appBuilder.storyboard.loading")} />}
      >
        <LazyStoryboardBoard boardId={boardId} readOnly />
      </React.Suspense>
    </Box>
    </ReadOnlyBoardLoader>
  );
};

export const StoryboardWidget: React.FC<StoryboardWidgetProps> = (props) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { value, designMode } = useWidgetRuntime({
    id: props.id,
    bindingMode: "read",
    binding: props.binding,
    events: props.events
  });
  const boardId = useMemo(() => getStoryboardId(value), [value]);

  if (designMode) {
    return (
      <Caption color="secondary">
        {t("i18n-next53.appBuilder.storyboard.bindOutput")}
      </Caption>
    );
  }
  if (!boardId) {
    return (
      <Caption color="secondary">
        {props.placeholder ?? t("i18n-next53.appBuilder.storyboard.noStoryboardYet")}
      </Caption>
    );
  }
  const href = `/studio/storyboard/${encodeURIComponent(boardId)}`;
  return (
    <FlexColumn gap={SPACING.sm}>
      <BoardView boardId={boardId} height={props.height ?? 640} />
      <EditorButton
        href={href}
        onClick={(event) => {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) {
            return;
          }
          event.preventDefault();
          navigate(href);
        }}
      >
        {t("i18n-next53.appBuilder.storyboard.openStoryboard")}
      </EditorButton>
    </FlexColumn>
  );
};
