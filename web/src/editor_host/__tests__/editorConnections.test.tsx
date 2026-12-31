import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { DraftConnection } from "@nodetool-ai/editor-kit/documentSync";
import { createScriptInstance } from "@nodetool-ai/script-editor/store";
import { StoryboardEditor } from "@nodetool-ai/storyboard-editor";
import { ReadOnlyBoardLoader } from "../../components/appbuilder/puck/StoryboardWidget";
import { queryClient } from "../../queryClient";
import { handleDocumentResourceChange } from "../../stores/documentSync";
import { useAuth } from "../../stores/useAuth";
import { useNotificationStore } from "../../stores/NotificationStore";
import { useWorkspaceTabsStore } from "../../stores/WorkspaceTabsStore";
import { asMock } from "../../test-utils/doubles";
import { trpcClient } from "../../trpc/client";
import { createWorkspaceConnections } from "../editorConnections";
import { useScriptServerSync } from "../script/useScriptServerSync";
import { hasStoryboardSaver } from "../storyboard/storyboardSaveRegistry";
import { useStoryboardServerSync, useWebStoryboardBinding } from "../storyboard/useStoryboardServerSync";
import { useStoryboardStore } from "../storyboard/StoryboardStore";
import { TimelineLinkedBoards } from "../timeline/components/shot/TimelineLinkedBoards";
import { WebTimelineCrossEditorProvider } from "../../components/workspace/timelineCrossEditorBridge";
import { getWebEditorHost, WebEditorHostProvider } from "../webEditorHost";

const mockBoard = {
  id: "linked-board",
  projectId: "board-project",
  name: "First draft",
  document: { shots: [] },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "rev-1"
};

jest.mock("../timeline/hooks/useLinkedBoardIds", () => ({
  useLinkedBoardIds: () => ["linked-board"]
}));
jest.mock("../timelineShots", () => ({
  useLinkedBoardIds: () => ["linked-board"],
  useLinkedShotTakes: () => {}
}));

jest.mock("../../components/appbuilder/puck/useWidgetRuntime", () => ({
  useWidgetRuntime: jest.fn()
}));

jest.mock("../../trpc/client", () => ({
  trpc: {
    useUtils: () => ({ scripts: { list: { invalidate: jest.fn() } } }),
    storyboards: { get: { useQuery: () => ({ data: mockBoard }) } }
  },
  trpcClient: {
    storyboards: {
      get: { query: jest.fn(async () => mockBoard) },
      update: { mutate: jest.fn(async () => ({ ...mockBoard, updatedAt: "rev-2" })) }
    },
    scripts: { get: { query: jest.fn() }, create: { mutate: jest.fn() } }
  }
}));

function BoardTab({ readOnly = false }: { readOnly?: boolean }) {
  const binding = useWebStoryboardBinding(mockBoard.id, readOnly);
  return <StoryboardEditor
    {...binding}
    slots={{ layout: ({ loadState }) => <span>Board {loadState}</span> }}
  />;
}

beforeEach(() => {
  jest.clearAllMocks();
  useAuth.setState({ state: "init", user: null, session: null, error: null });
  useNotificationStore.setState({ notifications: [] });
  queryClient.clear();
});

it("shares an active script writer only with the same account and ports", async () => {
  const owner = createScriptInstance();
  const sibling = createScriptInstance({ store: owner.store });
  const host = { ...getWebEditorHost(), userId: "owner", projectId: "project" };
  const dispose = jest.fn(async () => {});
  const connect = jest.fn((): DraftConnection => ({
    ready: Promise.resolve("ready"), handover: jest.fn(), dispose
  }));
  const acquire = createWorkspaceConnections("scripts", connect);
  const writer = acquire(owner, host, "script");
  const shared = acquire(sibling, { ...host }, "script");
  expect(await shared.ready).toBe("ready");
  for (const other of [
    { ...host, userId: "other" },
    { ...host, documents: { ...host.documents } },
    { ...host, scripts: undefined }
  ]) {
    const blocked = acquire(sibling, other, "script");
    expect(await blocked.ready).toBe("error");
    await blocked.dispose();
  }
  expect(connect).toHaveBeenCalledTimes(1);
  await writer.dispose();
  expect(dispose).not.toHaveBeenCalled();
  await shared.dispose();
  expect(dispose).toHaveBeenCalledTimes(1);
});

it("keeps the original project for an unscoped script tab while its first read is pending", async () => {
  const { activeProjectId } = useWorkspaceTabsStore.getState();
  useWorkspaceTabsStore.setState({ activeProjectId: "opened" });
  asMock(trpcClient.scripts.get.query).mockRejectedValueOnce(new Error("Script not found"));
  asMock(trpcClient.scripts.create.mutate).mockResolvedValueOnce({
    id: "local-script",
    name: "Local script",
    document: { sections: [], cast: [] },
    updatedAt: "rev-1"
  });
  try {
    const script = renderHook(() => useScriptServerSync("local-script"));
    expect(trpcClient.scripts.get.query).toHaveBeenCalledTimes(1);
    useWorkspaceTabsStore.setState({ activeProjectId: "another" });
    await waitFor(() => expect(script.result.current).toBe("ready"));
    expect(trpcClient.scripts.create.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: "local-script", projectId: "opened" })
    );
  } finally {
    useWorkspaceTabsStore.setState({ activeProjectId });
  }
});

it("shares the linked board's writer when the timeline belongs to a different project", async () => {
  const timeline = render(
    <WebEditorHostProvider projectId="timeline-project">
      <WebTimelineCrossEditorProvider>
        <TimelineLinkedBoards />
      </WebTimelineCrossEditorProvider>
    </WebEditorHostProvider>
  );
  await waitFor(() => {
    expect(useStoryboardStore.getState().serverRevisions[mockBoard.id]).toBe("rev-1");
  });
  render(
    <WebEditorHostProvider projectId={mockBoard.projectId}>
      <BoardTab />
    </WebEditorHostProvider>
  );
  expect(await screen.findByText("Board ready")).toBeInTheDocument();
  timeline.unmount();
  expect(trpcClient.storyboards.get.query).toHaveBeenCalledTimes(1);
});

function WidgetTitle() {
  const title = useStoryboardStore((state) => state.boards[mockBoard.id]?.title);
  return <span>Preview {title}</span>;
}

function openWidget() {
  return render(<ReadOnlyBoardLoader boardId={mockBoard.id}>
    <WidgetTitle />
  </ReadOnlyBoardLoader>);
}

it("keeps a pending edit when a read-only widget opens the same storyboard", async () => {
  const editor = renderHook(() => useStoryboardServerSync(mockBoard.id));
  await waitFor(() => expect(editor.result.current).toBe("ready"));
  act(() => useStoryboardStore.getState().setTitle(mockBoard.id, "Pending change"));
  const widget = openWidget();
  await screen.findByText("Preview First draft");
  expect(useStoryboardStore.getState().boards[mockBoard.id].title).toBe("Pending change");
  editor.unmount();
  await waitFor(() => expect(trpcClient.storyboards.update.mutate).toHaveBeenCalledTimes(1));
  expect(hasStoryboardSaver(mockBoard.id)).toBe(false);
  asMock(trpcClient.storyboards.get.query).mockResolvedValueOnce({
    ...mockBoard, name: "Published change", updatedAt: "rev-3"
  });
  act(() => handleDocumentResourceChange("storyboard", {
    id: mockBoard.id, event: "updated", updatedAt: "rev-3"
  }));
  await screen.findByText("Preview Published change");
  widget.unmount();
  expect(trpcClient.storyboards.update.mutate).toHaveBeenCalledTimes(1);
});

it("keeps a delayed widget load out of a subsequently opened editor", async () => {
  let release!: (board: typeof mockBoard) => void;
  const delayed = new Promise<typeof mockBoard>((resolve) => { release = resolve; });
  asMock(trpcClient.storyboards.get.query).mockReturnValueOnce(delayed);
  openWidget();
  expect(trpcClient.storyboards.get.query).toHaveBeenCalledTimes(1);
  const editor = renderHook(() => useStoryboardServerSync(mockBoard.id));
  await waitFor(() => expect(editor.result.current).toBe("ready"));
  act(() => useStoryboardStore.getState().setTitle(mockBoard.id, "Local draft"));
  await act(async () => release({ ...mockBoard, name: "Older preview" }));
  await screen.findByText("Preview Older preview");
  expect(useStoryboardStore.getState().boards[mockBoard.id].title).toBe("Local draft");
});

it.each([false, true])("offers retry after the previous project releases the board (readOnly=%s)", async (readOnly) => {
  const first = render(
    <WebEditorHostProvider projectId="first">
      <BoardTab />
    </WebEditorHostProvider>
  );
  await screen.findByText("Board ready");
  render(
    <WebEditorHostProvider projectId="second">
      <BoardTab readOnly={readOnly} />
    </WebEditorHostProvider>
  );
  expect(await screen.findByRole("alert")).toHaveTextContent("could not be opened");
  expect(useNotificationStore.getState().notifications.at(-1)?.content).toMatch(/close.*try again/i);
  expect(trpcClient.storyboards.get.query).toHaveBeenCalledTimes(1);
  first.unmount();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Board ready")).toBeInTheDocument();
  expect(trpcClient.storyboards.get.query).toHaveBeenCalledTimes(2);
});

it("replaces the board on account switch without flushing the old draft with new credentials", async () => {
  let activeAccount = "alice";
  const writesByAccount: Array<{ account: string; name?: string }> = [];
  asMock(trpcClient.storyboards.get.query).mockImplementation(async () => ({
    ...mockBoard,
    name: activeAccount === "alice" ? "Alice board" : "Bob board",
    updatedAt: activeAccount === "alice" ? "alice-rev-1" : "bob-rev-1"
  }));
  asMock(trpcClient.storyboards.update.mutate).mockImplementation(async (input: { name?: string }) => {
    writesByAccount.push({ account: activeAccount, name: input.name });
    return { ...mockBoard, name: input.name ?? mockBoard.name, updatedAt: `${activeAccount}-rev-2` };
  });

  function NamedBoardTab() {
    const binding = useWebStoryboardBinding(mockBoard.id);
    const title = useStoryboardStore((state) => state.boards[mockBoard.id]?.title);
    return (
      <StoryboardEditor
        {...binding}
        slots={{ layout: ({ loadState }) => <span>{loadState}:{title}</span> }}
      />
    );
  }

  useAuth.setState({ state: "logged_in", user: { id: "alice" } });
  queryClient.setQueryData(["asset", "alice-asset"], { id: "alice-asset" });

  const view = render(
    <WebEditorHostProvider projectId={mockBoard.projectId}>
      <NamedBoardTab />
    </WebEditorHostProvider>
  );
  try {
    expect(await screen.findByText("ready:Alice board")).toBeInTheDocument();
    act(() => useStoryboardStore.getState().setTitle(mockBoard.id, "Alice unsaved draft"));
    expect(useStoryboardStore.getState().boards[mockBoard.id].title).toBe("Alice unsaved draft");

    activeAccount = "bob";
    act(() => {
      useAuth.setState({ state: "logged_in", user: { id: "bob" } });
    });

    expect(await screen.findByText("ready:Bob board")).toBeInTheDocument();
    expect(writesByAccount).toEqual([]);
    expect(queryClient.getQueryData(["asset", "alice-asset"])).toBeUndefined();
    expect(useNotificationStore.getState().notifications).toEqual([]);

    act(() => useStoryboardStore.getState().setTitle(mockBoard.id, "Bob saved edit"));
    view.unmount();
    await waitFor(() => expect(writesByAccount).toHaveLength(1));
    expect(writesByAccount[0]).toEqual({ account: "bob", name: "Bob saved edit" });
  } finally {
    view.unmount();
  }
});

it("drops a pending write and follow-up edit from the old account when switching users", async () => {
  let activeAccount = "alice";
  let releaseAliceWrite!: (value: typeof mockBoard) => void;
  const aliceWritePending = new Promise<typeof mockBoard>((resolve) => {
    releaseAliceWrite = resolve;
  });
  const writesByAccount: Array<{ account: string; name?: string }> = [];
  asMock(trpcClient.storyboards.get.query).mockImplementation(async () => ({
    ...mockBoard,
    name: activeAccount === "alice" ? "Alice board" : "Bob board",
    updatedAt: activeAccount === "alice" ? "alice-rev-1" : "bob-rev-1"
  }));
  asMock(trpcClient.storyboards.update.mutate).mockImplementation(async (input: { name?: string }) => {
    const account = activeAccount;
    writesByAccount.push({ account, name: input.name });
    if (account === "alice") {
      return aliceWritePending;
    }
    return { ...mockBoard, name: input.name ?? mockBoard.name, updatedAt: "bob-rev-2" };
  });

  useAuth.setState({ state: "logged_in", user: { id: "alice" } });
  const hook = renderHook(
    () => {
      const binding = useWebStoryboardBinding(mockBoard.id);
      const loadState = useStoryboardServerSync(mockBoard.id);
      return { binding, loadState };
    },
    {
      wrapper: ({ children }) => (
        <WebEditorHostProvider projectId={mockBoard.projectId}>{children}</WebEditorHostProvider>
      )
    }
  );
  try {
    await waitFor(() => expect(hook.result.current.loadState).toBe("ready"));
    act(() => useStoryboardStore.getState().setTitle(mockBoard.id, "Alice first edit"));
    const flushPromise = hook.result.current.binding.instance.flush();
    await waitFor(() => expect(writesByAccount).toHaveLength(1));
    act(() => useStoryboardStore.getState().setTitle(mockBoard.id, "Alice second edit"));

    activeAccount = "bob";
    act(() => {
      useAuth.setState({ state: "logged_in", user: { id: "bob" } });
    });

    await waitFor(() =>
      expect(useStoryboardStore.getState().boards[mockBoard.id]?.title).toBe("Bob board")
    );
    await flushPromise;
    expect(writesByAccount).toEqual([{ account: "alice", name: "Alice first edit" }]);

    await act(async () => {
      releaseAliceWrite({ ...mockBoard, name: "Alice first edit", updatedAt: "alice-rev-2" });
      await Promise.resolve();
    });
    expect(useStoryboardStore.getState().boards[mockBoard.id]?.title).toBe("Bob board");
    expect(useStoryboardStore.getState().serverRevisions[mockBoard.id]).toBe("bob-rev-1");
    expect(writesByAccount).toEqual([{ account: "alice", name: "Alice first edit" }]);
  } finally {
    hook.unmount();
  }
});
