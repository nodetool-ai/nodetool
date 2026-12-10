/**
 * The start page's recent projects: the newest four, newest first, each
 * opening its project (or, with no saved tabs, its newest document), and
 * nothing at all before the first project exists.
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";

const doc = (ref: string, name: string, updatedAt: string) => ({
  type: "storyboard",
  ref,
  name,
  updatedAt,
  status: null,
  spendUsd: 0,
  unpricedCount: 0,
  thumbnails: [],
  preview: null
});

const summary = (
  id: string,
  name: string,
  updatedAt: string,
  documents: ReturnType<typeof doc>[] = []
) => ({
  project: { id, name, kind: "spot", createdAt: updatedAt, updatedAt },
  documents,
  spend: { totalUsd: 0, unpricedCount: 0, byCategory: [] }
});

let summaries: { data: unknown } = { data: [] };
const openProject = jest.fn();
const openTab = jest.fn();
let activeTabId: string | null = null;
let activeProjectId: string | null = null;

const listAssets = jest.fn();
jest.mock("../../../trpc/client", () => ({
  trpcClient: { assets: { list: { query: () => listAssets() } } }
}));
jest.mock("../../../hooks/useProjects", () => ({
  useProjectSummaries: () => summaries,
  useOpenProject: () => openProject
}));

jest.mock("../../../stores/WorkspaceTabsStore", () => ({
  PROJECT_LIST_REF: "projects",
  LOOSE_PROJECT_ID: "default",
  useWorkspaceTabsStore: Object.assign(
    (
      selector: (state: {
        openTab: jest.Mock;
        activeProjectId: string | null;
        personalProjectId: string | null;
      }) => unknown
    ) => selector({ openTab, activeProjectId, personalProjectId: null }),
    { getState: () => ({ activeTabId }) }
  )
}));

jest.mock("../ProjectLifecycleActions", () => ({
  __esModule: true,
  default: () => null
}));

import RecentProjects from "../RecentProjects";

const renderRecent = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <RecentProjects />
    </ThemeProvider>
  );

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  openProject.mockResolvedValue(true);
  listAssets.mockResolvedValue({ assets: [{ id: "asset-1" }], next: null });
  activeTabId = null;
  activeProjectId = null;
});

afterEach(() => {
  act(() => jest.runOnlyPendingTimers());
  jest.useRealTimers();
});

const user = () => userEvent.setup({ advanceTimers: jest.advanceTimersByTime });

describe("RecentProjects", () => {
  it("renders nothing before the first project exists", () => {
    summaries = { data: [] };
    const { container } = renderRecent();
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the four newest projects, newest first", () => {
    summaries = {
      data: [
        summary("a", "Oldest", "2026-10-01T00:00:00.000Z"),
        summary("b", "Newest", "2026-10-19T00:00:00.000Z"),
        summary("c", "Third", "2026-10-10T00:00:00.000Z"),
        summary("d", "Second", "2026-10-15T00:00:00.000Z"),
        summary("e", "Fourth", "2026-10-05T00:00:00.000Z")
      ]
    };
    renderRecent();
    const cards = screen
      .getAllByRole("button")
      .filter((button) => button.getAttribute("aria-label") !== null);
    expect(cards.map((card) => card.getAttribute("aria-label"))).toEqual([
      "Newest",
      "Second",
      "Third",
      "Fourth"
    ]);
  });

  it("leaves out the open project, whose work is the recent list below (Home F4)", () => {
    summaries = {
      data: [
        summary("a", "Open one", "2026-10-19T00:00:00.000Z"),
        summary("b", "Other", "2026-10-10T00:00:00.000Z")
      ]
    };
    activeProjectId = "a";
    renderRecent();
    expect(screen.queryByRole("button", { name: "Open one" })).toBeNull();
    expect(screen.getByRole("button", { name: "Other" })).toBeInTheDocument();
  });

  it("opens a project from its card and the list from View all", async () => {
    summaries = { data: [summary("a", "Aurora", "2026-10-19T00:00:00.000Z")] };
    renderRecent();
    await user().click(screen.getByRole("button", { name: "Aurora" }));
    expect(openProject).toHaveBeenCalledWith(
      expect.objectContaining({ id: "a", name: "Aurora" })
    );
    await user().click(
      screen.getByRole("button", { name: "View all projects" })
    );
    expect(openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: "project-list", ref: "projects" })
    );
  });

  it("opens the newest document, then focuses the Assets tab", async () => {
    summaries = {
      data: [
        summary("a", "Aurora", "2026-10-19T00:00:00.000Z", [
          doc("sb-old", "Teaser", "2026-10-02T00:00:00.000Z"),
          doc("sb-new", "Launch film", "2026-10-18T00:00:00.000Z")
        ])
      ]
    };
    renderRecent();
    await user().click(screen.getByRole("button", { name: "Aurora" }));
    await waitFor(() => expect(openTab).toHaveBeenCalledTimes(2));
    expect(openTab.mock.calls.map(([tab]) => tab.ref)).toEqual([
      "sb-new",
      "assets"
    ]);
  });

  it("focuses the Assets tab when the project reopens its tabs", async () => {
    summaries = { data: [summary("a", "Aurora", "2026-10-19T00:00:00.000Z")] };
    activeTabId = "storyboard:sb-1";
    renderRecent();
    await user().click(screen.getByRole("button", { name: "Aurora" }));
    await waitFor(() =>
      expect(openTab).toHaveBeenCalledWith(
        expect.objectContaining({ type: "page", ref: "assets", projectId: "a" })
      )
    );
    expect(openTab).toHaveBeenCalledTimes(1);
  });
});
