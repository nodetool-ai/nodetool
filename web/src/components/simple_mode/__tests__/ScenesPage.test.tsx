/**
 * ScenesPage lists a project's storyboards and timelines and offers distinct
 * New timeline and New storyboard actions instead of a single New scene button.
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

import mockTheme from "../../../__mocks__/themeMock";

const mockDocuments: {
  data: { documents: { type: string; ref: string; name: string }[] } | undefined;
  isLoading: boolean;
} = {
  data: { documents: [] },
  isLoading: false
};
const mockOpenTab = jest.fn();
const mockStartStoryboard = jest.fn(async () => true);
const mockCreateTimeline = jest.fn(async () => undefined);
const mockCatalogCalls: unknown[] = [];

jest.mock("../../../stores/WorkspaceTabsStore", () => ({
  LOOSE_PROJECT_ID: "default",
  useWorkspaceTabsStore: <T,>(
    selector: (s: {
      activeProjectId: string | null;
      personalProjectId: string | null;
      openTab: jest.Mock;
    }) => T
  ): T =>
    selector({
      activeProjectId: "project-1",
      personalProjectId: "personal-1",
      openTab: mockOpenTab
    })
}));

jest.mock("../../../trpc/client", () => ({
  trpc: {
    projects: {
      documentPage: {
        useQuery: () => mockDocuments
      }
    }
  }
}));

jest.mock("../../workspace/useGuidedFlowStarters", () => ({
  useGuidedFlowStarters: () => ({
    starters: [
      {
        id: "storyboard",
        title: "Storyboard",
        description: "Plan shots",
        start: mockStartStoryboard
      }
    ],
    starting: null
  })
}));

jest.mock("../../workspace/newDocumentCatalog", () => ({
  useNewDocumentCatalog: (options: unknown) => {
    mockCatalogCalls.push(options);
    return {
      entries: [
        {
          key: "video",
          label: "Timeline",
          menuLabel: "New timeline",
          type: "timeline",
          icon: null,
          create: mockCreateTimeline
        }
      ],
      creating: null
    };
  }
}));

jest.mock("../../projects/ProjectDocumentCard", () => ({
  __esModule: true,
  default: ({
    document,
    actions
  }: {
    document: { name: string };
    actions?: React.ReactNode;
  }) => (
    <div data-testid="project-doc-card" aria-label={document.name}>
      <span>{document.name}</span>
      {actions}
    </div>
  )
}));

import ScenesPage from "../ScenesPage";

const renderScenesPage = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <ScenesPage />
    </ThemeProvider>
  );

describe("ScenesPage", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCatalogCalls.length = 0;
    mockDocuments.data = { documents: [] };
    mockDocuments.isLoading = false;
  });

  it("offers New timeline and New storyboard instead of New scene when empty", () => {
    renderScenesPage();

    expect(screen.getByText("Storyboards and timelines in this project.")).toBeInTheDocument();
    expect(screen.getByText("No storyboards or timelines yet")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "New timeline" })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "New storyboard" })).toHaveLength(2);
    expect(screen.queryByText("New scene")).toBeNull();
    expect(mockCatalogCalls[0]).toEqual({ projectId: "project-1" });
  });

  it("creates a timeline when New timeline is clicked", async () => {
    const user = userEvent.setup();
    renderScenesPage();

    await user.click(screen.getAllByRole("button", { name: "New timeline" })[0]);

    await waitFor(() => expect(mockCreateTimeline).toHaveBeenCalledTimes(1));
    expect(mockStartStoryboard).not.toHaveBeenCalled();
  });

  it("starts a storyboard in the active project when New storyboard is clicked", async () => {
    const user = userEvent.setup();
    renderScenesPage();

    await user.click(screen.getAllByRole("button", { name: "New storyboard" })[0]);

    await waitFor(() =>
      expect(mockStartStoryboard).toHaveBeenCalledWith("project-1")
    );
    expect(mockCreateTimeline).not.toHaveBeenCalled();
  });

  it("renders storyboards and timelines and hides non-scene documents", () => {
    mockDocuments.data = {
      documents: [
        { type: "storyboard", ref: "sb-1", name: "Opening board" },
        { type: "timeline", ref: "tl-1", name: "Rough cut" },
        { type: "workflow", ref: "wf-1", name: "Ignored workflow" }
      ]
    };
    renderScenesPage();

    expect(screen.getByText("Opening board")).toBeInTheDocument();
    expect(screen.getByText("Rough cut")).toBeInTheDocument();
    expect(screen.queryByText("Ignored workflow")).toBeNull();
    expect(screen.getAllByRole("button", { name: "New timeline" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "New storyboard" })).toHaveLength(1);
  });

  it("offers Use (view mode) and Edit (edit mode) on every scene", async () => {
    const user = userEvent.setup();
    mockDocuments.data = {
      documents: [
        { type: "storyboard", ref: "sb-1", name: "Opening board" },
        { type: "timeline", ref: "tl-1", name: "Rough cut" }
      ]
    };
    renderScenesPage();

    const useButtons = screen.getAllByRole("button", { name: "Use" });
    const editButtons = screen.getAllByRole("button", { name: "Edit" });
    expect(useButtons).toHaveLength(2);
    expect(editButtons).toHaveLength(2);

    await user.click(useButtons[0]);
    expect(mockOpenTab).toHaveBeenCalledWith({
      type: "storyboard",
      ref: "sb-1",
      mode: "view",
      title: "Opening board",
      projectId: "project-1"
    });

    await user.click(editButtons[1]);
    expect(mockOpenTab).toHaveBeenCalledWith({
      type: "timeline",
      ref: "tl-1",
      mode: "edit",
      title: "Rough cut",
      projectId: "project-1"
    });
  });
});
