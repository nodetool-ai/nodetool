/**
 * The agent's chat for a creative canvas. Each turn sends the board as the
 * focused document and the selected items, so "this one" means the selection.
 * The agent answers on the board through the `ui_canvas_*` tools.
 */

import { memo, useCallback, useEffect, useMemo } from "react";
import { isModelSelected, type UiDocumentRef } from "@nodetool-ai/protocol";

import AssistantChatPanel, { type PrepareMessage } from "../chat/assistant/AssistantChatPanel";
import type { ChatAutoSend } from "../chat/containers/ChatView";
import { VIEW_HEADER, buildAgentView } from "./agentView";
import { useCreativeCanvas, useCreativeCanvasStoreApi } from "./CreativeCanvasStore";
import { isThreadBusy } from "./useAgentActivity";
import { getThreadRuntime } from "../../core/chat/threadRuntime";
import useGlobalChatStore from "../../stores/GlobalChatStore";

const STARTERS = [
  {
    label: "Explore three directions",
    prompt: "Look at the selected image and explore three different lighting directions next to it. Keep the subject consistent."
  },
  {
    label: "Read my marks",
    prompt: "Look at what I marked on the selected images and tell me on the board what you think I want changed."
  },
  {
    label: "Compare the takes",
    prompt: "Compare the takes in this group and add a short note next to each with its strengths."
  }
] as const;

const CanvasAgentPanel = (): React.ReactElement => {
  const store = useCreativeCanvasStoreApi();
  const id = useCreativeCanvas((state) => state.id);
  const title = useCreativeCanvas((state) => state.title);
  const turnId = useCreativeCanvas((state) => state.agentTurn?.id ?? null);
  const turnPhase = useCreativeCanvas((state) => state.agentTurn?.phase ?? null);
  const threadId = useCreativeCanvas((state) => state.agentThreadId);
  const busy = useGlobalChatStore((state) => isThreadBusy(getThreadRuntime(state, threadId).status));

  // A turn ends when the thread goes idle, which starts the next queued one.
  useEffect(() => {
    if (turnPhase === "running" && !busy) {
      store.getState().finishAgentTurn();
    }
  }, [store, turnPhase, busy]);

  const focused = useMemo<UiDocumentRef>(() => ({ type: "canvas", id, title }), [id, title]);

  const autoSend = useMemo<ChatAutoSend | null>(() => {
    const turn = store.getState().agentTurn;
    if (!turnId || !turn || turn.id !== turnId) {
      return null;
    }
    let claimed = false;
    return {
      prompt: turn.prompt,
      claim: () => {
        if (claimed) {
          return false;
        }
        claimed = true;
        // With no model the panel drafts into its own composer, which is hidden
        // here. Hand the text back to the canvas composer instead.
        const model = useGlobalChatStore.getState().getSelectedModel(store.getState().agentThreadId);
        if (!isModelSelected(model)) {
          store.getState().failAgentTurn(turnId, "Choose a model below, then send again.");
          return false;
        }
        return true;
      },
      onSettled: (sent) => {
        if (sent) {
          store.getState().agentTurnDelivered(turnId);
          return;
        }
        const chat = useGlobalChatStore.getState();
        const reason = getThreadRuntime(chat, store.getState().agentThreadId).error ?? chat.error;
        store.getState().failAgentTurn(turnId, reason ?? "The message was not sent.");
      }
    };
  }, [store, turnId]);

  const getSelection = useCallback(() => {
    const ids = store
      .getState()
      .items.filter((item) => store.getState().selectedIds.includes(item.id) && item.type !== "ink")
      .map((item) => item.id);
    return ids.length > 0 ? { item_ids: ids } : null;
  }, [store]);

  // Every message carries the board, also one typed in this panel. A message
  // from the board has its picture already, taken when the person sent it.
  const prepareMessage = useCallback<PrepareMessage>(
    async (message) => {
      const content = message.content;
      if (!Array.isArray(content)) {
        return message;
      }
      const texts = content.flatMap((block) => (block.type === "text" ? [block.text] : []));
      // Edit and Retry send the first message again, with its picture.
      if (texts.some((text) => text.startsWith(VIEW_HEADER))) {
        return message;
      }
      const state = store.getState();
      const turn = state.agentTurn;
      const fromBoard = turn?.phase === "sending" && turn.view && texts.includes(turn.prompt);
      const pending = fromBoard && turn.view ? turn.view : buildAgentView(state);
      if (!fromBoard) {
        state.markSeen();
      }
      const view = await pending;
      return {
        ...message,
        content: [
          ...content,
          ...view.images.map((uri) => ({
            type: "image_url" as const,
            image: { type: "image" as const, uri }
          })),
          { type: "text" as const, text: view.facts }
        ]
      };
    },
    [store]
  );

  const handleThreadId = useCallback(
    (threadId: string | null) => {
      store.getState().setAgentThreadId(threadId);
    },
    [store]
  );

  return (
    <AssistantChatPanel
      chatSource="canvas_assistant"
      focused={focused}
      getSelection={getSelection}
      onThreadId={handleThreadId}
      prepareMessage={prepareMessage}
      autoSend={autoSend}
      welcomeTitle="Work on the board together"
      welcomeBody="Select images or notes and ask. The agent reads your selection, your marks and your picks, and answers on the canvas."
      starterPrompts={STARTERS}
      composerPlaceholder="Ask about the selection"
    />
  );
};

export default memo(CanvasAgentPanel);
