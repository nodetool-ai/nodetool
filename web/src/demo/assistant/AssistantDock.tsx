/** @jsxImportSource @emotion/react */
/**
 * AssistantDock — the editor assistant panel, replayed from a chat cast track.
 *
 * Every document surface (sketch, script, storyboard, JS script, app) docks the
 * same assistant: `AssistantChatPanel`, which is `ChatView` plus a header. The
 * production panel opens a websocket and owns a live thread, so a backend-free
 * replay renders `ChatView` directly — the same component, driven by the fold
 * in `../chat/chatReplay.ts` instead of by the socket.
 *
 * Used by `../doc/DocDemoPlayer.tsx` beside the document, and available to any
 * other player that wants to show the assistant that drove a run.
 */
import React, { useLayoutEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";

import ChatView from "../../components/chat/containers/ChatView";
import { FlexRow, Text } from "../../components/ui_primitives";
import type { LanguageModel } from "../../stores/ApiTypes";
import type { ChatCastEvent } from "../chat/chatCastTypes";
import { computeChatStateAt, seedChatGlobalState } from "../chat/chatReplay";
import { applyAnchoredChatScroll } from "../chat/focusScroll";
import "./AssistantDock.css";

const DEMO_THREAD_ID = "demo-assistant-thread";

/** Default dock width, matching the editor's assistant dock at 1920×1080. */
export const ASSISTANT_DOCK_WIDTH_PX = 520;

export interface AssistantDockProps {
  /** The assistant conversation, in chat-cast events. */
  events: ChatCastEvent[];
  /** Elapsed time into the cast, in milliseconds. */
  timeMs: number;
  /** Heading above the thread, e.g. "Sketch Assistant". */
  title: string;
  /** Model badge shown in the composer. */
  model: LanguageModel;
  style?: React.CSSProperties;
  /** Focus targets whose anchor establishes a scroll position held for the shot. */
  focusIds?: readonly string[];
}

export function AssistantDock({
  events,
  timeMs,
  title,
  model,
  style,
  focusIds = []
}: AssistantDockProps): React.JSX.Element {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollPositions = useRef(new Map<string, number>());
  const state = useMemo(
    () => computeChatStateAt(events, timeMs),
    [events, timeMs]
  );

  // Mirror into GlobalChatStore before paint: the tool-call spinner and the
  // todo sidebar read a few fields off the global store instead of props.
  useLayoutEffect(() => {
    seedChatGlobalState(DEMO_THREAD_ID, state);
    applyAnchoredChatScroll(rootRef.current, focusIds, scrollPositions);
  }, [focusIds, state]);

  return (
    <div
      ref={rootRef}
      data-assistant-dock
      data-focus-id="assistant-dock"
      role="region"
      aria-label={t("i18n-next93.assistantDock.ariaLabel")}
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: 0,
        ...style
      }}
    >
      <FlexRow
        data-focus-id="assistant-title"
        align="center"
        className="nt-web-assistant-dock-46af02-sx-1"
      >
        <Text size="small" weight={600}>
          {title}
        </Text>
      </FlexRow>
      <div data-focus-id="assistant-thread" style={{ flex: 1, minHeight: 0 }}>
        <ChatView
          status={state.status}
          replayElapsedSeconds={state.elapsedSeconds}
          messages={state.messages}
          sendMessage={async () => {}}
          progress={state.progress}
          total={state.total}
          progressMessage={state.progressMessage}
          runningToolCallId={state.runningToolCallId}
          model={model}
          showNewChatButton={false}
          externalScroll
        />
      </div>
    </div>
  );
}

export default AssistantDock;
