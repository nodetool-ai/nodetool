/** Live agent state for the canvas: one hook behind the dock and the cursor. */

import { useMemo } from "react";

import { agentHeadline, deriveActivity, type AgentActivity } from "./agentActivity";
import { useCreativeCanvas, type AgentTurn } from "./CreativeCanvasStore";
import type { ThreadRuntime, ThreadRuntimeStatus } from "../../core/chat/threadRuntime";
import useGlobalChatStore, { useThreadRuntime } from "../../stores/GlobalChatStore";

export const isThreadBusy = (status: ThreadRuntimeStatus): boolean =>
  status === "loading" || status === "streaming" || status === "stopping";

/** Whether a prompt in this thread blocks the agent until the person answers. */
const useNeedsInput = (threadId: string | null): boolean =>
  useGlobalChatStore((state) =>
    threadId !== null &&
    [state.pendingApprovals, state.pendingPlanApprovals, state.pendingSecretRequests].some(
      (pending) => Object.values(pending).some((request) => request.thread_id === threadId)
    )
  );

export interface LiveAgent {
  threadId: string | null;
  turn: AgentTurn | null;
  runtime: ThreadRuntime;
  activity: AgentActivity;
  /** True from the keypress until the thread goes idle. */
  isWorking: boolean;
  needsInput: boolean;
  headline: string;
}

export const useAgentActivity = (): LiveAgent => {
  const threadId = useCreativeCanvas((state) => state.agentThreadId);
  const turn = useCreativeCanvas((state) => state.agentTurn);
  const items = useCreativeCanvas((state) => state.items);
  const tags = useCreativeCanvas((state) => state.tags);
  const runtime = useThreadRuntime(threadId);
  const messages = useGlobalChatStore((state) =>
    threadId ? state.messageCache[threadId] : undefined
  );
  const needsInput = useNeedsInput(threadId);
  const busy = isThreadBusy(runtime.status);
  const sending = turn?.phase === "sending";

  // Until the new message lands, the newest turn in the thread is the old one.
  const activity = useMemo(
    () => deriveActivity(sending ? undefined : messages, busy, items, tags),
    [messages, sending, busy, items, tags]
  );

  return {
    threadId,
    turn,
    runtime,
    activity,
    isWorking: turn !== null || busy,
    needsInput,
    headline: agentHeadline({ turn, runtime, activity, needsInput })
  };
};
