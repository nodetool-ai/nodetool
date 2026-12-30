import { act, renderHook } from "@testing-library/react";
import { createDocumentFeed } from "@nodetool-ai/editor-kit/feed";
import type { Shot } from "@nodetool-ai/protocol";
import { useScriptStore } from "../script/ScriptStore";
import { useStoryboardStore } from "../storyboard/StoryboardStore";
import { useDocumentFocusStore } from "../../stores/DocumentFocusStore";
import { useDeriveStoryboard } from "../useDeriveStoryboard";
import { useScriptLineShotLink } from "../useScriptShotLinks";
import { useLinkedScript } from "../useLinkedScript";

let mockShots: Shot[] = [];
const mockScriptFetch = jest.fn();
const mockBoardFetch = jest.fn();
const mockOpenTab = jest.fn();
const mockFeed = createDocumentFeed();
const mockCreateBoard = jest.fn(async ({document}: {document: {shots: Shot[]}}) => {
  mockShots = document.shots;
  return { projectId: "project" };
});
let mockText = "The platform is empty.";

jest.mock("../webEditorHost", () => ({
  useWebEditorHost: () => ({
    storyboards: { create: mockCreateBoard },
    documents: mockFeed
  })
}));
jest.mock("../../stores/WorkspaceTabsStore", () => ({
  useWorkspaceTabsStore: { getState: () => ({ openTab: mockOpenTab }) },
  creationProjectId: () => "project"
}));
jest.mock("../../trpc/client", () => ({
  trpcClient: {
    scripts: {
      get: { query: async () => ({ updatedAt: "initial" }) },
      update: { mutate: async () => ({ updatedAt: "linked" }) }
    }
  },
  trpc: {
    storyboards: { get: { useQuery: () => ({
      data: { document: { shots: mockShots }, projectId: "project" },
      refetch: mockBoardFetch
    }) } },
    scripts: { get: { useQuery: () => ({
      data: { document: {
        cast: [],
        sections: [{id: "section", lines: [{ id: "line", text: mockText, takes: [] }]}]
      } },
      refetch: mockScriptFetch
    }) } }
  }
}));

it("derives and follows a shot, then refreshes either linked document without its editor mounted", async () => {
  const scriptId = "script";
  useScriptStore.getState().loadScript(scriptId, {
    title: "Departure", cast: [], timelineId: null, storyboardId: null,
    sections: [{id: "section", lines: [{ id: "line", text: mockText, takes: [] }]}]
  });
  const action = renderHook(() => useDeriveStoryboard());
  let boardId = "";
  await act(async () => {
    ({boardId} = await action.result.current.derive(scriptId, { open: false }));
  });
  expect(mockCreateBoard).toHaveBeenCalledTimes(1);
  expect(useStoryboardStore.getState().boards[boardId]).toBeUndefined();
  expect(mockShots[0].script_line_ids).toEqual(["line"]);
  const gutter = renderHook(() => useScriptLineShotLink(scriptId, "line"));
  const sibling = renderHook(() => useScriptLineShotLink(scriptId, "other"));
  gutter.result.current.shotLink?.open();
  expect(mockOpenTab).toHaveBeenCalledWith(expect.objectContaining({ ref: boardId, projectId: "project" }));
  expect(useDocumentFocusStore.getState().pending).toEqual({ type: "storyboard", ref: boardId, shotId: mockShots[0].id });

  mockShots = [{ ...mockShots[0], action: "Motion" }];
  mockFeed.publish("storyboard", boardId, null);
  expect(mockBoardFetch).toHaveBeenCalledTimes(1);
  gutter.rerender();
  expect(gutter.result.current.shotLink?.shot.action).toBe("Motion");
  gutter.unmount();
  sibling.unmount();
  mockFeed.publish("storyboard", boardId, null);
  expect(mockBoardFetch).toHaveBeenCalledTimes(1);

  useScriptStore.getState().removeScript(scriptId);
  useStoryboardStore.getState().ensureBoard(boardId);
  useStoryboardStore.getState().loadBoard(boardId, {
    ...useStoryboardStore.getState().boards[boardId], shots: mockShots,
    screenplay: { id: boardId, type:"screenplay", title:"Departure", script_id:scriptId, shots:mockShots }
  });
  const linked = renderHook(() => useLinkedScript(boardId));
  expect(linked.result.current.source?.linesById.get("line")?.text).toBe(mockText);
  mockText = "The train arrives.";
  mockFeed.publish("script", scriptId, null);
  expect(mockScriptFetch).toHaveBeenCalledTimes(1);
  linked.rerender();
  expect(linked.result.current.source?.linesById.get("line")?.text).toBe(mockText);
  expect(linked.result.current.draftLoaded).toBe(false);
  linked.unmount();
  useStoryboardStore.getState().removeBoard(boardId);
});
