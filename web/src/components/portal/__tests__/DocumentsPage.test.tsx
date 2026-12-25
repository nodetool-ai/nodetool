import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

const mockUseMediaQuery = jest.fn(() => false);
jest.mock("@mui/material", () => {
  const actual = jest.requireActual("@mui/material");
  return {
    ...actual,
    useMediaQuery: () => mockUseMediaQuery()
  };
});

import mockTheme from "../../../__mocks__/themeMock";
import { useWorkspaceTabsStore } from "../../../stores/WorkspaceTabsStore";
import { useAuth } from "../../../stores/useAuth";
import DocumentsPage from "../DocumentsPage";

const mockOpenPageTab = jest.fn();
// Drawing a cover fetches files and needs a canvas. Its own test covers that.
jest.mock("../DocumentCover", () => ({
  __esModule: true,
  default: ({ source }: { source: { type: string } }) => (
    <div data-testid="cover">{source.type}</div>
  )
}));

jest.mock("../../workspace/openPageTab", () => ({
  openPageTab: (...args: unknown[]) => mockOpenPageTab(...args)
}));

jest.mock("../../workspace/OpenMenu", () => ({
  __esModule: true,
  default: ({ open, onClose }: { open: boolean; onClose: () => void }) =>
    open ? (
      <div role="menu" aria-label="New menu">
        <button type="button" onClick={onClose}>
          Close new menu
        </button>
      </div>
    ) : null
}));

const mockProjects = [
  { id: "personal:u1", name: "Personal", isPersonal: true },
  { id: "proj-launch", name: "Launch Video", isPersonal: false }
];

jest.mock("../../../hooks/useProjects", () => ({
  useProjects: () => ({ data: mockProjects, isPending: false, error: null })
}));

interface MockDocument {
  type:
    | "storyboard"
    | "script"
    | "timeline"
    | "sketch"
    | "application"
    | "jsscript"
    | "game"
    | "workflow"
    | "text";
  ref: string;
  name: string;
  updatedAt: string;
  status:
    | { kind: "storyboard"; shots: number; stills: number; clips: number }
    | { kind: "timeline"; clips: number; durationMs: number }
    | { kind: "script"; lines: number; voiced: number; stale: number }
    | null;
  spendUsd: number;
  unpricedCount: number;
  thumbnails: unknown[];
  preview: null;
}

interface MockAsset {
  id: string;
  name: string;
  content_type: string;
  created_at: string;
  updated_at?: string;
}

let mockDocumentPageData: {
  documents: MockDocument[];
  total: number;
  partial: boolean;
} = {
  documents: [],
  total: 0,
  partial: false
};
let mockCanvasAssets: MockAsset[] = [];

const mockDocumentPageQuery = jest.fn();
const mockAssetsListQuery = jest.fn();

jest.mock("../../../trpc/client", () => ({
  trpc: {
    projects: {
      documentPage: {
        useQuery: (input: unknown, options?: unknown) => {
          mockDocumentPageQuery(input, options);
          return {
            data: mockDocumentPageData,
            isPending: false,
            error: null,
            refetch: jest.fn()
          };
        }
      }
    },
    assets: {
      list: {
        useQuery: (
          input: { content_type?: string; project_id?: string },
          options?: unknown
        ) => {
          mockAssetsListQuery(input, options);
          if (input.content_type === "application/vnd.nodetool.canvas+json") {
            return {
              data: { assets: mockCanvasAssets, next: null },
              isPending: false,
              error: null
            };
          }
          return { data: { assets: [], next: null }, isPending: false, error: null };
        }
      }
    }
  }
}));

const ALL_DOCUMENTS: MockDocument[] = [
  {
    type: "storyboard",
    ref: "sb-1",
    name: "Product Reveal Cut",
    updatedAt: "2026-12-14T10:00:00Z",
    status: { kind: "storyboard", shots: 12, stills: 12, clips: 8 },
    spendUsd: 1.2,
    unpricedCount: 0,
    thumbnails: [],
    preview: null
  },
  {
    type: "timeline",
    ref: "tl-1",
    name: "Master Edit 16:9",
    updatedAt: "2026-12-14T09:00:00Z",
    status: { kind: "timeline", clips: 6, durationMs: 42_000 },
    spendUsd: 0,
    unpricedCount: 0,
    thumbnails: [],
    preview: null
  },
  {
    type: "workflow",
    ref: "wf-1",
    name: "Batch Thumbnail Upscaler",
    updatedAt: "2026-12-14T08:00:00Z",
    status: null,
    spendUsd: 0,
    unpricedCount: 0,
    thumbnails: [],
    preview: null
  },
  {
    type: "application",
    ref: "app-1",
    name: "Social Aspect Exporter",
    updatedAt: "2026-12-14T07:00:00Z",
    status: null,
    spendUsd: 0,
    unpricedCount: 0,
    thumbnails: [],
    preview: null
  },
  {
    type: "sketch",
    ref: "sk-1",
    name: "Key Art Composite",
    updatedAt: "2026-12-14T06:00:00Z",
    status: null,
    spendUsd: 0,
    unpricedCount: 0,
    thumbnails: [],
    preview: null
  },
  {
    type: "text",
    ref: "tx-1",
    name: "Voiceover Notes.md",
    updatedAt: "2026-12-14T05:00:00Z",
    status: null,
    spendUsd: 0,
    unpricedCount: 0,
    thumbnails: [],
    preview: null
  },
  {
    type: "script",
    ref: "sc-1",
    name: "Launch Voiceover",
    updatedAt: "2026-12-14T04:00:00Z",
    status: { kind: "script", lines: 8, voiced: 8, stale: 0 },
    spendUsd: 0,
    unpricedCount: 0,
    thumbnails: [],
    preview: null
  },
  {
    type: "jsscript",
    ref: "js-1",
    name: "export-clips.js",
    updatedAt: "2026-12-14T03:00:00Z",
    status: null,
    spendUsd: 0,
    unpricedCount: 0,
    thumbnails: [],
    preview: null
  },
  {
    type: "game",
    ref: "gm-1",
    name: "Interactive End Card",
    updatedAt: "2026-12-14T02:00:00Z",
    status: null,
    spendUsd: 0,
    unpricedCount: 0,
    thumbnails: [],
    preview: null
  }
];

const CANVAS_ASSETS: MockAsset[] = [
  {
    id: "cv-1",
    name: "Moodboard.canvas.json",
    content_type: "application/vnd.nodetool.canvas+json",
    created_at: "2026-12-14T01:00:00Z",
    updated_at: "2026-12-14T01:30:00Z"
  }
];

const renderPage = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <DocumentsPage />
    </ThemeProvider>
  );

describe("DocumentsPage", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUseMediaQuery.mockReturnValue(false);
    mockDocumentPageData = {
      documents: ALL_DOCUMENTS,
      total: ALL_DOCUMENTS.length,
      partial: false
    };
    mockCanvasAssets = CANVAS_ASSETS;
    useAuth.setState({ user: { id: "u1" } as never });
    useWorkspaceTabsStore.setState({
      tabs: [],
      activeTabId: null,
      activeProjectId: "proj-launch",
      personalProjectId: "personal:u1",
      projectSessions: {}
    });
  });

  it("renders project scope header without a laundry-list subtitle and lists every project document type", () => {
    renderPage();

    expect(screen.getByText("Launch Video")).toBeInTheDocument();
    expect(
      screen.queryByText("Launch Video · Project documents")
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Storyboards, timelines, workflows/)
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 1, name: "Documents" })
    ).toBeInTheDocument();
    expect(screen.queryByText("Sorted by last updated")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Sort documents: Last updated/ })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Grid view" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(screen.getByRole("button", { name: "List view" })).toHaveAttribute(
      "aria-pressed",
      "false"
    );
    expect(screen.queryByText("Node workflow")).not.toBeInTheDocument();
    expect(screen.queryByText(/Open →/)).not.toBeInTheDocument();

    const list = screen.getByRole("list", { name: "Project documents" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(10);

    // Storyboard metrics stay aligned and timelines show duration once.
    const storyboardCard = within(list).getByRole("button", {
      name: "Product Reveal Cut"
    });
    expect(
      within(storyboardCard).getByText("12 shots · 12/12 stills · 8/12 clips")
    ).toBeInTheDocument();
    const timelineCard = within(list).getByRole("button", {
      name: "Master Edit 16:9"
    });
    expect(within(timelineCard).getAllByText(/0:42/)).toHaveLength(1);

    for (const title of [
      "Product Reveal Cut",
      "Master Edit 16:9",
      "Batch Thumbnail Upscaler",
      "Social Aspect Exporter",
      "Key Art Composite",
      "Voiceover Notes.md",
      "Launch Voiceover",
      "export-clips.js",
      "Interactive End Card",
      "Moodboard"
    ]) {
      expect(within(list).getByRole("button", { name: title })).toBeInTheDocument();
    }
  });

  it("sorts documents via the inline sort dropdown and switches between Grid and List views", async () => {
    const user = userEvent.setup();
    renderPage();

    const getOrderedTitles = () => {
      const list = screen.getByRole("list", { name: "Project documents" });
      return within(list)
        .getAllByRole("button")
        .map((btn) => btn.getAttribute("aria-label"));
    };

    // Default sort is Last updated (newest first).
    expect(getOrderedTitles()[0]).toBe("Product Reveal Cut");

    // Sort alphabetically via Name A–Z.
    await user.click(
      screen.getByRole("button", { name: /Sort documents: Last updated/ })
    );
    await user.click(screen.getByRole("menuitemradio", { name: "Name A–Z" }));
    expect(
      screen.getByRole("button", { name: /Sort documents: Name A–Z/ })
    ).toBeInTheDocument();
    expect(getOrderedTitles()[0]).toBe("Batch Thumbnail Upscaler");

    // Sort by Type.
    await user.click(
      screen.getByRole("button", { name: /Sort documents: Name A–Z/ })
    );
    await user.click(screen.getByRole("menuitemradio", { name: "Type" }));
    expect(
      screen.getByRole("button", { name: /Sort documents: Type/ })
    ).toBeInTheDocument();
    expect(getOrderedTitles()[0]).toBe("Social Aspect Exporter");

    // Switch to compact List view and open a document.
    await user.click(screen.getByRole("button", { name: "List view" }));
    expect(screen.getByRole("button", { name: "List view" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    const list = screen.getByRole("list", { name: "Project documents" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(10);
    await user.click(
      within(list).getByRole("button", { name: "Batch Thumbnail Upscaler" })
    );
    expect(useWorkspaceTabsStore.getState().activeTabId).toBe("workflow:wf-1");
  });

  it("shows live counts on filter chips, separates Scripts from Text, hides zero-count chips, and filters across categories", async () => {
    const user = userEvent.setup();
    renderPage();

    const filterGroup = screen.getByRole("group", {
      name: "Document type filters"
    });
    expect(
      within(filterGroup).getByRole("button", { name: /All.*10/ })
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      within(filterGroup).getByRole("button", { name: /Sketches.*1/ })
    ).toBeInTheDocument();
    expect(
      within(filterGroup).getByRole("button", { name: /Scripts.*2/ })
    ).toBeInTheDocument();
    expect(
      within(filterGroup).getByRole("button", { name: /Text.*1/ })
    ).toBeInTheDocument();
    expect(
      within(filterGroup).getByRole("button", { name: /Games.*1/ })
    ).toBeInTheDocument();

    await user.click(
      within(filterGroup).getByRole("button", { name: /Sketches/ })
    );
    let list = screen.getByRole("list", { name: "Project documents" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(
      within(list).getByRole("button", { name: "Key Art Composite" })
    ).toBeInTheDocument();

    // Scripts chip includes voiceover scripts and JS scripts.
    await user.click(
      within(filterGroup).getByRole("button", { name: /Scripts/ })
    );
    list = screen.getByRole("list", { name: "Project documents" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(
      within(list).getByRole("button", { name: "Launch Voiceover" })
    ).toBeInTheDocument();
    expect(
      within(list).getByRole("button", { name: "export-clips.js" })
    ).toBeInTheDocument();

    // Text chip shows text/markdown files only.
    await user.click(within(filterGroup).getByRole("button", { name: /Text/ }));
    list = screen.getByRole("list", { name: "Project documents" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(
      within(list).getByRole("button", { name: "Voiceover Notes.md" })
    ).toBeInTheDocument();
  });

  it("hides zero-count type chips unless active", () => {
    mockDocumentPageData = {
      documents: ALL_DOCUMENTS.filter((doc) => doc.type !== "game"),
      total: ALL_DOCUMENTS.length - 1,
      partial: false
    };
    renderPage();

    const filterGroup = screen.getByRole("group", {
      name: "Document type filters"
    });
    expect(
      within(filterGroup).queryByRole("button", { name: /Games/ })
    ).not.toBeInTheDocument();
  });

  it("filters by search query and recovers cleanly via Clear filters", async () => {
    const user = userEvent.setup();
    renderPage();

    const searchInput = screen.getByRole("textbox", {
      name: "Search documents"
    });
    await user.type(searchInput, "nonexistent-doc");

    expect(
      screen.getByText("No matching documents in Launch Video")
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));

    expect(searchInput).toHaveValue("");
    expect(
      within(
        screen.getByRole("list", { name: "Project documents" })
      ).getAllByRole("listitem")
    ).toHaveLength(10);
  });

  it("gives every grid card a cover, and names the type of a card with no metrics", () => {
    renderPage();

    const list = screen.getByRole("list", { name: "Project documents" });
    const covers = within(list).getAllByTestId("cover");
    expect(covers).toHaveLength(10);
    expect(
      within(
        within(list).getByRole("button", { name: "Batch Thumbnail Upscaler" })
      ).getByText("Workflow")
    ).toBeInTheDocument();
  });

  it("asks for no asset but canvases, so 3D models and SVGs stay in the Library", () => {
    renderPage();

    const contentTypes = mockAssetsListQuery.mock.calls.map(
      ([input]) => (input as { content_type?: string }).content_type
    );
    expect(new Set(contentTypes)).toEqual(
      new Set(["application/vnd.nodetool.canvas+json"])
    );
    expect(
      screen.queryByRole("button", { name: /^3D/ })
    ).not.toBeInTheDocument();
  });

  it("opens the clicked document in a workspace tab", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole("button", { name: "Moodboard" }));

    const state = useWorkspaceTabsStore.getState();
    expect(state.activeTabId).toBe("canvas:cv-1");
    expect(state.tabs).toContainEqual(
      expect.objectContaining({
        type: "canvas",
        ref: "cv-1",
        title: "Moodboard",
        projectId: "proj-launch"
      })
    );
  });

  it("opens Examples and the New menu from header actions", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(
      screen.getByRole("button", { name: "Start from an example" })
    );
    expect(mockOpenPageTab).toHaveBeenCalledWith("examples");

    await user.click(screen.getByRole("button", { name: "New" }));
    expect(screen.getByRole("menu", { name: "New menu" })).toBeInTheDocument();
  });

  it("renders empty project state with New and Start from an example actions", async () => {
    const user = userEvent.setup();
    mockDocumentPageData = { documents: [], total: 0, partial: false };
    mockCanvasAssets = [];
    renderPage();

    expect(
      screen.getByText("No documents in Launch Video yet")
    ).toBeInTheDocument();

    const exampleButtons = screen.getAllByRole("button", {
      name: "Start from an example"
    });
    expect(exampleButtons.length).toBeGreaterThanOrEqual(2);
    await user.click(exampleButtons[1]);
    expect(mockOpenPageTab).toHaveBeenCalledWith("examples");
  });

  it("drops the duplicate Documents heading and page New button on mobile", async () => {
    const user = userEvent.setup();
    mockUseMediaQuery.mockReturnValue(true);
    renderPage();

    expect(screen.getByText("Launch Video")).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { level: 1, name: "Documents" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("Launch Video · Project documents")
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "New" })
    ).not.toBeInTheDocument();
    const examplesLink = screen.getByRole("button", {
      name: /Start from an example/
    });
    expect(examplesLink).toBeInTheDocument();
    await user.click(examplesLink);
    expect(mockOpenPageTab).toHaveBeenCalledWith("examples");
    expect(
      within(
        screen.getByRole("list", { name: "Project documents" })
      ).getAllByRole("listitem")
    ).toHaveLength(10);
  });
});
