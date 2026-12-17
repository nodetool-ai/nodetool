import { StrictMode, useEffect, type ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import type { ProjectDetail } from "../../components/projects/projectStatus";
import { useResumeProject } from "../useResumeProject";

const mockOpenProject = jest.fn();
const mockOpenTab = jest.fn();
let mockActiveTabId: string | null = null;

const mockListAssets = jest.fn();
jest.mock("../../trpc/client", () => ({
  trpcClient: {
    assets: {
      list: { query: (input: unknown) => mockListAssets(input) }
    }
  }
}));
jest.mock("../useProjects", () => ({
  useOpenProject: () => mockOpenProject
}));
jest.mock("../../stores/WorkspaceTabsStore", () => ({
  useWorkspaceTabsStore: Object.assign(
    (selector: (state: { openTab: typeof mockOpenTab }) => unknown) =>
      selector({ openTab: mockOpenTab }),
    { getState: () => ({ activeTabId: mockActiveTabId }) }
  )
}));

const detail: ProjectDetail = {
  project: {
    id: "a",
    name: "Aurora",
    kind: "spot",
    isPersonal: false,
    archivedAt: null,
    threadId: null,
    folder: {
      workspace_id: "ws-aurora",
      path: "/Users/me/NodeTool/Aurora",
      origin: "created",
      is_accessible: true,
      on_delete: "trash",
      moving: null
    },
    createdAt: "2026-10-19T00:00:00.000Z",
    updatedAt: "2026-10-19T00:00:00.000Z"
  },
  documents: [],
  entities: [],
  spend: { totalUsd: 0, unpricedCount: 0, byCategory: [] }
};
const withDocument: ProjectDetail = {
  ...detail,
  documents: [
    {
      type: "storyboard",
      ref: "sb-new",
      name: "Launch film",
      updatedAt: "2026-10-18T00:00:00.000Z",
      status: null,
      spendUsd: 0,
      unpricedCount: 0,
      thumbnails: [],
      preview: null
    }
  ]
};
const assetsTab = {
  type: "page",
  ref: "assets",
  mode: "view",
  title: "Library",
  projectId: "a"
};
const strictWrapper = ({ children }: { children: ReactNode }) => (
  <StrictMode>{children}</StrictMode>
);

beforeEach(() => {
  jest.clearAllMocks();
  mockOpenProject.mockResolvedValue(true);
  mockListAssets.mockResolvedValue({ assets: [{ id: "asset-1" }], next: null });
  mockActiveTabId = null;
});

it.each([detail, withDocument])(
  "ignores project opening completed after unmount ($documents.length documents)",
  async (project) => {
    let resolveOpen!: (opened: boolean) => void;
    mockOpenProject.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        resolveOpen = resolve;
      })
    );
    const { result, unmount } = renderHook(useResumeProject);
    act(() => result.current(project));
    unmount();
    await act(async () => resolveOpen(true));
    expect(mockOpenTab).not.toHaveBeenCalled();
  }
);

it("opens the newest document, then focuses the Assets tab", async () => {
  const { result } = renderHook(useResumeProject);
  await act(async () => result.current(withDocument));
  expect(mockOpenTab.mock.calls).toEqual([
    [
      {
        type: "storyboard",
        ref: "sb-new",
        title: "Launch film",
        projectId: "a"
      }
    ],
    [assetsTab]
  ]);
});

it("focuses the Assets tab over restored tabs", async () => {
  mockActiveTabId = "saved-tab";
  const { result } = renderHook(useResumeProject);
  await act(async () => result.current(withDocument));
  expect(mockOpenTab.mock.calls).toEqual([[assetsTab]]);
});

it("focuses the Assets tab of an empty project", async () => {
  const { result } = renderHook(useResumeProject);
  await act(async () => result.current(detail));
  expect(mockOpenTab.mock.calls).toEqual([[assetsTab]]);
});

it("asks the server for one asset of the project", async () => {
  const { result } = renderHook(useResumeProject);
  await act(async () => result.current(detail));
  expect(mockListAssets).toHaveBeenCalledWith({ project_id: "a", page_size: 1 });
});

it("skips the Assets tab when the project has no assets", async () => {
  mockListAssets.mockResolvedValue({ assets: [], next: null });
  const { result } = renderHook(useResumeProject);
  await act(async () => result.current(withDocument));
  expect(mockOpenTab.mock.calls.map(([tab]) => tab.ref)).toEqual(["sb-new"]);
});

it("skips the Assets tab when the asset check fails", async () => {
  mockListAssets.mockRejectedValue(new Error("offline"));
  const { result } = renderHook(useResumeProject);
  await act(async () => result.current(detail));
  expect(mockOpenTab).not.toHaveBeenCalled();
});

it("does nothing when the project does not open", async () => {
  mockOpenProject.mockResolvedValue(false);
  const { result } = renderHook(useResumeProject);
  await act(async () => result.current(withDocument));
  expect(mockOpenTab).not.toHaveBeenCalled();
});

it("opens the Assets tab once per click in StrictMode", async () => {
  renderHook(
    () => {
      const resume = useResumeProject();
      useEffect(() => resume(detail), [resume]);
    },
    { wrapper: strictWrapper, reactStrictMode: true }
  );
  await act(async () => {});
  expect(mockOpenProject).toHaveBeenCalled();
  expect(mockOpenTab).toHaveBeenCalledWith(assetsTab);
});
