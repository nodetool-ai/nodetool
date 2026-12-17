import "@testing-library/jest-dom";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "@mui/material/styles";
import { MemoryRouter } from "react-router-dom";
import type { RouterOutputs } from "../../../trpc/client";
import mockTheme from "../../../__mocks__/themeMock";
import AppsPage from "../AppsPage";
import type { ExampleAppSummary } from "../../../utils/exampleApps";

const mockUseApplications = jest.fn();
const mockCreateMutateAsync = jest.fn();
const mockListExampleApps = jest.fn();
const mockOpenTab = jest.fn();
const mockAddNotification = jest.fn();
const mockSetPanelVisibility = jest.fn();

jest.mock("../../../hooks/useApplications", () => ({
  __esModule: true,
  useApplications: (projectId?: string) => mockUseApplications(projectId),
  useCreateApplication: () => ({
    mutateAsync: (...args: unknown[]) => mockCreateMutateAsync(...args),
    isPending: false
  })
}));

jest.mock("../../../utils/exampleApps", () => ({
  __esModule: true,
  listExampleApps: (...args: unknown[]) => mockListExampleApps(...args)
}));

jest.mock("../../../stores/WorkspaceTabsStore", () => ({
  __esModule: true,
  LOOSE_PROJECT_ID: "loose",
  creationProjectId: () => "project-alpha",
  useWorkspaceTabsStore: <T,>(
    selector: (s: {
      activeProjectId: string | null;
      personalProjectId: string | null;
      openTab: (...args: unknown[]) => void;
    }) => T
  ) =>
    selector({
      activeProjectId: "project-alpha",
      personalProjectId: "personal:1",
      openTab: (...args: unknown[]) => mockOpenTab(...args)
    })
}));

jest.mock("../../../stores/PanelStore", () => ({
  __esModule: true,
  usePanelStore: <T,>(
    selector: (s: { setVisibility: (visible: boolean) => void }) => T
  ) => selector({ setVisibility: mockSetPanelVisibility })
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

type ApplicationListItem = RouterOutputs["applications"]["list"][number];

const OWN_APPS: ApplicationListItem[] = [
  {
    id: "app-1",
    projectId: "project-alpha",
    name: "Product Copy Studio",
    description: "Draft campaign copy from a product brief.",
    operationCount: 2,
    isRecipe: false,
    recipeSlug: null,
    recipeCategory: null,
    updatedAt: "2026-12-10T10:00:00.000Z"
  }
];

const EXAMPLE_APPS: ExampleAppSummary[] = [
  {
    slug: "vary-image",
    name: "Vary Image",
    description: "Change one thing about a photo and keep the rest.",
    workflows: ["Edit a Still with Words"],
    operationCount: 1,
    thumbnailUrl: null,
    needs: { modelKinds: [], requiredSettings: [] }
  },
  {
    slug: "sku-factory",
    name: "SKU Factory",
    description: "New setting, new light, or a clean cutout.",
    workflows: ["Backdrop", "Relight"],
    operationCount: 2,
    thumbnailUrl: null,
    needs: { modelKinds: ["image_model"], requiredSettings: [] }
  }
];

function renderAppsPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  });
  return render(
    <MemoryRouter initialEntries={["/workspace"]}>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider theme={mockTheme}>
          <AppsPage />
        </ThemeProvider>
      </QueryClientProvider>
    </MemoryRouter>
  );
}

describe("AppsPage", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUseApplications.mockReturnValue({
      data: OWN_APPS,
      isLoading: false,
      isError: false,
      refetch: jest.fn()
    });
    mockListExampleApps.mockResolvedValue(EXAMPLE_APPS);
  });

  it("renders own apps scoped to the active project alongside example apps without workflows", async () => {
    renderAppsPage();

    expect(mockUseApplications).toHaveBeenCalledWith("project-alpha");
    expect(
      await screen.findByRole("button", { name: /product copy studio/i })
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: /vary image/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /sku factory/i })
    ).toBeInTheDocument();
    // Never displays workflow template sections or cross-search workflow rows.
    expect(screen.queryByText(/example workflows/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/workflows that match/i)).not.toBeInTheDocument();
  });

  it("filters between All, My apps, and Examples scopes and searches across both", async () => {
    const user = userEvent.setup();
    renderAppsPage();

    await screen.findByRole("button", { name: /vary image/i });

    const scopeGroup = screen.getByRole("group", { name: "Filter apps" });
    await user.click(within(scopeGroup).getByRole("button", { name: "My apps" }));
    expect(
      screen.getByRole("button", { name: /product copy studio/i })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /vary image/i })
    ).not.toBeInTheDocument();

    await user.click(within(scopeGroup).getByRole("button", { name: "Examples" }));
    expect(
      screen.queryByRole("button", { name: /product copy studio/i })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /vary image/i })
    ).toBeInTheDocument();

    await user.click(within(scopeGroup).getByRole("button", { name: "All" }));
    const search = screen.getByRole("textbox", { name: "Search apps" });
    await user.type(search, "campaign");
    expect(
      screen.getByRole("button", { name: /product copy studio/i })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /vary image/i })
    ).not.toBeInTheDocument();

    await user.clear(search);
    await user.type(search, "nonexistent-xyz");
    expect(screen.getByText("No apps match your search")).toBeInTheDocument();
    const clearButtons = screen.getAllByRole("button", { name: "Clear search" });
    await user.click(clearButtons[clearButtons.length - 1]);
    expect(
      screen.getByRole("button", { name: /vary image/i })
    ).toBeInTheDocument();
  });

  it("opens own apps, example apps, and creates a new app in the active project", async () => {
    mockCreateMutateAsync.mockResolvedValue({
      id: "app-new",
      name: "Untitled app",
      projectId: "project-alpha"
    });
    const user = userEvent.setup();
    renderAppsPage();

    await user.click(
      await screen.findByRole("button", { name: /product copy studio/i })
    );
    expect(mockOpenTab).toHaveBeenCalledWith({
      type: "application",
      ref: "app-1",
      mode: "view",
      title: "Product Copy Studio",
      projectId: "project-alpha"
    });

    await user.click(await screen.findByRole("button", { name: /vary image/i }));
    expect(mockOpenTab).toHaveBeenCalledWith({
      type: "example-app",
      ref: "vary-image",
      mode: "view",
      title: "Vary Image"
    });

    await user.click(screen.getByRole("button", { name: "New app" }));
    await waitFor(() =>
      expect(mockCreateMutateAsync).toHaveBeenCalledWith({
        name: "Untitled app",
        description: "",
        projectId: "project-alpha"
      })
    );
    expect(mockOpenTab).toHaveBeenCalledWith({
      type: "application",
      ref: "app-new",
      mode: "view",
      title: "Untitled app",
      projectId: "project-alpha"
    });
  });
});
