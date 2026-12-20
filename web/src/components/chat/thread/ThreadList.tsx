/** @jsxImportSource @emotion/react */
import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import { createStyles } from "./ThreadList.styles";
import { ThreadItem } from "./ThreadItem";
import { EmptyThreadList } from "./EmptyThreadList";
import { ConfirmDialog } from "../../ui_primitives";
import { MOTION } from "../../ui_primitives";
import type { ThreadListProps } from "../types/thread.types";
import { sortThreadsByDate } from "../utils/threadUtils";
import { groupByDate } from "../../../utils/groupByDate";
import { formatDayMonth } from "../../../utils/formatUtils";

export type { ThreadInfo } from "../types/thread.types";

/** Length of the row's exit transition, taken from the style it runs on. */
const DELETE_ANIMATION_MS = Number.parseInt(MOTION.normal, 10);

function formatGroupDate(dateStr: string): string {
  return formatDayMonth(dateStr).toUpperCase();
}

const ThreadList: React.FC<ThreadListProps> = ({
  threads,
  currentThreadId,
  onSelectThread,
  onDeleteThread,
  onRenameThread,
  getThreadPreview,
  isFiltered = false
}) => {
  const theme = useTheme<Theme>();
  const { t } = useTranslation();
  const componentStyles = useMemo(() => createStyles(theme), [theme]);
  // The row whose deletion is awaiting confirmation, and the row currently
  // animating out. One dialog for the whole list, not one per row.
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const animationTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map()
  );
  const onDeleteThreadRef = useRef(onDeleteThread);
  onDeleteThreadRef.current = onDeleteThread;

  useEffect(
    () => () => {
      for (const [threadId, timer] of animationTimersRef.current.entries()) {
        clearTimeout(timer);
        onDeleteThreadRef.current(threadId);
      }
      animationTimersRef.current.clear();
    },
    []
  );

  const handleRequestDelete = useCallback((threadId: string) => {
    setPendingDeleteId(threadId);
  }, []);

  const handleCancelDelete = useCallback(() => {
    setPendingDeleteId(null);
  }, []);

  const handleConfirmDelete = useCallback(() => {
    if (!pendingDeleteId) {
      return;
    }
    const threadId = pendingDeleteId;
    setPendingDeleteId(null);
    setDeletingId(threadId);
    const existing = animationTimersRef.current.get(threadId);
    if (existing !== undefined) {
      clearTimeout(existing);
    }
    const timer = setTimeout(() => {
      animationTimersRef.current.delete(threadId);
      setDeletingId((current) => (current === threadId ? null : current));
      onDeleteThreadRef.current(threadId);
    }, DELETE_ANIMATION_MS);
    animationTimersRef.current.set(threadId, timer);
  }, [pendingDeleteId]);

  const pendingLabel = pendingDeleteId
    ? threads?.[pendingDeleteId]?.title || getThreadPreview(pendingDeleteId)
    : "";

  const listElements = useMemo(() => {
    const elements: React.ReactNode[] = [];

    if (threads && Object.keys(threads).length > 0) {
      const threadEntries = sortThreadsByDate(threads);

      // If there is only one thread, just render it with date
      if (threadEntries.length === 1) {
        const [singleId, singleThread] = threadEntries[0];
        elements.push(
          <ThreadItem
            key={singleId}
            threadId={singleId}
            thread={singleThread}
            isSelected={singleId === currentThreadId}
            isDeleting={singleId === deletingId}
            onSelect={onSelectThread}
            onRequestDelete={handleRequestDelete}
            onRename={onRenameThread}
            previewText={getThreadPreview(singleId)}
          />
        );
      } else {
        // Group by human-readable relative label
        let lastHeaderLabel: string | null = null;

        const now = new Date();

        threadEntries.forEach(([threadId, thread]) => {
          const dateStr = thread.updatedAt;
          const updatedAt = new Date(dateStr);

          const headerLabel = groupByDate(updatedAt, now);

          if (headerLabel !== lastHeaderLabel) {
            elements.push(
              <li key={`group-${headerLabel}`} className="thread-date-group">
                <span className="group-label">{headerLabel}</span>
                <span className="group-date">{formatGroupDate(dateStr)}</span>
              </li>
            );
            lastHeaderLabel = headerLabel;
          }

          elements.push(
            <ThreadItem
              key={threadId}
              threadId={threadId}
              thread={thread}
              isSelected={threadId === currentThreadId}
              isDeleting={threadId === deletingId}
              onSelect={onSelectThread}
              onRequestDelete={handleRequestDelete}
              onRename={onRenameThread}
              previewText={getThreadPreview(threadId)}
            />
          );
        });
      }
    }

    return elements;
  }, [
    threads,
    currentThreadId,
    deletingId,
    onSelectThread,
    handleRequestDelete,
    onRenameThread,
    getThreadPreview
  ]);

  return (
    <div className="thread-list-container" css={componentStyles}>
      <ul className="thread-list">
        {!threads || Object.keys(threads).length === 0 || listElements.length === 0 ? (
          <EmptyThreadList isFiltered={isFiltered} />
        ) : (
          listElements
        )}
      </ul>
      {pendingDeleteId && (
        <ConfirmDialog
          open
          onClose={handleCancelDelete}
          onConfirm={handleConfirmDelete}
          title={t("i18n-next54.thread.deleteTitle")}
          content={t("i18n-next54.thread.deleteContent", { name: pendingLabel })}
          confirmText={t("i18n-next54.thread.delete")}
          cancelText={t("common.cancel")}
        />
      )}
    </div>
  );
};

export default memo(ThreadList);
