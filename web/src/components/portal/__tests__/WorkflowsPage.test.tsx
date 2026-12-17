import "@testing-library/jest-dom";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "@mui/material/styles";
import { MemoryRouter } from "react-router-dom";
import mockTheme from "../../../__mocks__/themeMock";
import WorkflowsPage from "../WorkflowsPage";
import type { Workflow } from "../../../stores/ApiTypes";

const mockListWorkflows = jest.fn();
const mockLoadTemplates = jest.fn();
const mockCreateNew = jest.fn();
const mockHandleExampleClick = jest.fn();
const mockOpenTab = jest.fn();
const mockAddNotification = jest.fn();
const mockSetPanelVisibility = jest.fn();

jest.mock("../../../trpc/client", () => ({
  __esModule: true,
  trpcClient: {
    workflows: {
      list: { query: (...args: unknown[]) => mockListWorkflows(...args) }
    }
  }
}));

jest.mock("../../../contexts/WorkflowManagerContext", () => ({
  __esModule: true,
  useWorkflowManager: <T,>(
    selector: (s: {
      loadTemplates: (...args: unknown[]) => unknown;
      createNew: (...args: unknown[]) => unknown;
    }) => T
  ) =>
    selector({
      loadTemplates: (...args: unknown[]) => mockLoadTemplates(...args),
      createNew: (...args: unknown[]) => mockCreateNew(...args)
    })
}));

jest.mock("../../../hooks/useWorkflowActions", () => ({
  __esModule: true,
  useWorkflowActions: () => ({
    handleExampleClick: (...args: unknown[]) => mockHandleExampleClick(...args),
    loadingExampleId: null
  })
}));

jest.mock("../../../stores/WorkspaceTabsStore", () => ({
  __esModule: true,
  LOOSE_PROJECT_ID: "loose",
  creationProjectId: () => "project-beta",
  useWorkspaceTabsStore: <T,>(
    selector: (s: {
      activeProjectId: string | null;
      personalProjectId: string | null;
      openTab: (...args: unknown[]) => void;
    }) => T
  ) =>
    selector({
      activeProjectId: "project-beta",
      personalProjectId: "personal:1",
      openTab: (...args: unknown[]) => mockOpenTab(...args)
    })
}));

jest.mock("../../../stores/PanelStore", () => ({
  __esModule: true,
  usePanelStore: {
    getState: () => ({ setVisibility: mockSetPanelVisibility })
  }
}));

jest.mock("../../../stores/NotificationStore", () => ({
  __esModule: true,
  useNotificationStore: <T,>(
    selector: (s: { addNotification: (...args: unknown[]) => void }) => T
  ) => selector({ addNotification: mockAddNotification })
}));

jest.mock("../../../stores/KeyPressedStore", () => ({
  __esModule: true,
  useGlobalCombo: () => {}
}));

const makeWorkflow = (
  id: string,
  name: string,
  overrides: Partial<Workflow> = {}
): Workflow =>
  ({
    id,
    name,
    description: `${name} description`,
    tags: [],
    thumbnail_url: null,
    access: "private",
    project_id: "project-beta",
    run_mode: "workflow",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
    graph: {
      nodes: [
        { id: "n1", type: "nodetool.input.StringInput", data: {}, ui_properties: {} }
      ],
      edges: []
    },
    ...overrides
  }) as unknown as Workflow;

const OWN_WORKFLOWS: Workflow[] = [
  makeWorkflow("wf-1", "Brand Image Pipeline", {
    description: "Upscale and grade studio photography."
  }),
  makeWorkflow("wf-app-row", "Hidden Legacy App Row", {
    run_mode: "app"
  })
];

const EXAMPLE_WORKFLOWS: Workflow[] = [
  makeWorkflow("ex-1", "Podcast Cutter", {
    description: "Split a long recording into clips.",
    tags: ["audio"],
    needs: { modelKinds: [], requiredSettings: [] }
  }),
  makeWorkflow("ex-2", "Style Transfer", {
    description: "Restyle a portrait photo.",
    tags: ["image"],
    needs: { modelKinds: ["image_model"], requiredSettings: [] }
  })
];

function renderWorkflowsPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  });
  return render(
    <MemoryRouter initialEntries={["/workspace"]}>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider theme={mockTheme}>
          <WorkflowsPage />
        </ThemeProvider>
      </QueryClientProvider>
    </MemoryRouter>
  );
}

describe("WorkflowsPage", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockListWorkflows.mockResolvedValue({
      workflows: OWN_WORKFLOWS,
      next: null
    });
    mockLoadTemplates.mockResolvedValue({
      workflows: EXAMPLE_WORKFLOWS,
      next: null
    });
  });

  it("renders own workflows and example workflows while excluding app rows", async () => {
    renderWorkflowsPage();

    expect(
      await screen.findByRole("button", { name: /brand image pipeline/i })
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: /podcast cutter/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /style transfer/i })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /hidden legacy app row/i })
    ).not.toBeInTheDocument();
    expect(mockListWorkflows).toHaveBeenCalledWith({
      cursor: "",
      limit: 1000,
      project_id: "project-beta"
    });
    expect(screen.queryByText(/example apps/i)).not.toBeInTheDocument();
  });

  it("filters by scope, category, and search query", async () => {
    const user = userEvent.setup();
    renderWorkflowsPage();

    await screen.findByRole("button", { name: /podcast cutter/i });

    const scopeGroup = screen.getByRole("group", { name: "Filter workflows" });
    await user.click(
      within(scopeGroup).getByRole("button", { name: "My workflows" })
    );
    expect(
      screen.getByRole("button", { name: /brand image pipeline/i })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /podcast cutter/i })
    ).not.toBeInTheDocument();

    await user.click(within(scopeGroup).getByRole("button", { name: "Examples" }));
    expect(
      screen.queryByRole("button", { name: /brand image pipeline/i })
    ).not.toBeInTheDocument();

    const categoryGroup = screen.getByRole("group", {
      name: "Filter by category"
    });
    await user.click(within(categoryGroup).getByText("Audio"));
    expect(
      screen.getByRole("button", { name: /podcast cutter/i })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /style transfer/i })
    ).not.toBeInTheDocument();

    await user.click(within(categoryGroup).getByText("All"));
    await user.click(within(scopeGroup).getByRole("button", { name: "All" }));

    const search = screen.getByRole("textbox", { name: "Search workflows" });
    await user.type(search, "studio");
    expect(
      screen.getByRole("button", { name: /brand image pipeline/i })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /podcast cutter/i })
    ).not.toBeInTheDocument();

    await user.clear(search);
    await user.type(search, "nothing-matches-this");
    expect(
      screen.getByText("No workflows match your search")
    ).toBeInTheDocument();
    const clearButtons = screen.getAllByRole("button", { name: "Clear search" });
    await user.click(clearButtons[clearButtons.length - 1]);
    expect(
      screen.getByRole("button", { name: /podcast cutter/i })
    ).toBeInTheDocument();
  });

  it("opens own workflows, copies example workflows, and creates a new workflow", async () => {
    mockCreateNew.mockResolvedValue({
      id: "wf-created",
      name: "Untitled workflow",
      project_id: "project-beta"
    });
    const user = userEvent.setup();
    renderWorkflowsPage();

    await user.click(
      await screen.findByRole("button", { name: /brand image pipeline/i })
    );
    expect(mockOpenTab).toHaveBeenCalledWith({
      type: "workflow",
      ref: "wf-1",
      mode: "edit",
      title: "Brand Image Pipeline",
      projectId: "project-beta"
    });

    await user.click(
      await screen.findByRole("button", { name: /podcast cutter/i })
    );
    expect(mockHandleExampleClick).toHaveBeenCalledWith(EXAMPLE_WORKFLOWS[0]);

    await user.click(screen.getByRole("button", { name: "New workflow" }));
    await waitFor(() =>
      expect(mockCreateNew).toHaveBeenCalledWith("project-beta")
    );
    expect(mockOpenTab).toHaveBeenCalledWith({
      type: "workflow",
      ref: "wf-created",
      mode: "edit",
      title: "Untitled workflow",
      projectId: "project-beta"
    });
  });
});
