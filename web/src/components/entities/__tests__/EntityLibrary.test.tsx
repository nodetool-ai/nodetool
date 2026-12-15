import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

import type { Entity } from "@nodetool-ai/protocol";
import mockTheme from "../../../__mocks__/themeMock";
import EntityLibrary from "../EntityLibrary";
import { useWorkspaceTabsStore } from "../../../stores/WorkspaceTabsStore";
import { useAuth } from "../../../stores/useAuth";
import { useEntityLibraryStore } from "../../../stores/EntityLibraryStore";
import {
  readEntitySetupDraft,
  writeEntitySetupDraft
} from "../../setup/entity/entitySetupDraft";

const mockUseEntities = jest.fn<
  { data: Entity[]; isLoading: boolean },
  [string | undefined]
>(() => ({ data: [], isLoading: false }));
const mockDeleteMutate = jest.fn();

jest.mock("../../../serverState/useEntities", () => ({
  useEntities: (projectId?: string) => mockUseEntities(projectId),
  useDeleteEntity: () => ({ mutate: mockDeleteMutate })
}));

const mockProjects = [
  { id: "personal:u1", name: "Personal", isPersonal: true },
  { id: "project-a", name: "Aurora", isPersonal: false },
  { id: "project-b", name: "Beacon", isPersonal: false }
];

jest.mock("../../../hooks/useProjects", () => ({
  useProjects: () => ({ data: mockProjects, isPending: false, error: null })
}));

jest.mock("../../../hooks/useResolvedMediaUri");

jest.mock("../../setup/entity/EntitySetupHost", () => ({
  __esModule: true,
  default: ({
    draftKey,
    initialAssetId,
    onBusyChange
  }: {
    draftKey?: string;
    initialAssetId?: string;
    onBusyChange?: (busy: boolean) => void;
  }) => (
    <div
      data-testid="entity-setup"
      data-draft-key={draftKey}
      data-initial-asset-id={initialAssetId ?? ""}
    >
      Guided entity setup
      <button type="button" onClick={() => onBusyChange?.(true)}>
        Start saving
      </button>
    </div>
  )
}));

const renderLibrary = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <EntityLibrary />
    </ThemeProvider>
  );

const draft = {
  version: 1 as const,
  stage: "details" as const,
  details: {
    kind: "character" as const,
    name: "Nova",
    descriptor: "",
    tags: ""
  },
  assetId: null
};

describe("EntityLibrary", () => {
  beforeEach(() => {
    mockUseEntities.mockClear();
    mockUseEntities.mockReturnValue({ data: [], isLoading: false });
    mockDeleteMutate.mockClear();
    useAuth.setState({ user: null });
    useEntityLibraryStore.setState({ createRequested: false });
    useWorkspaceTabsStore.setState({
      tabs: [],
      activeTabId: null,
      activeProjectId: null,
      personalProjectId: null,
      projectSessions: {}
    });
  });

  it("opens the guided flow from its primary create action", async () => {
    const user = userEvent.setup();
    render(
      <ThemeProvider theme={mockTheme}>
        <EntityLibrary />
      </ThemeProvider>
    );

    await user.click(screen.getAllByRole("button", { name: "Add reference" })[0]);

    expect(screen.getByTestId("entity-setup")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Back to references" })
    ).toBeInTheDocument();
  });

  it("keeps a separate draft per project", async () => {
    const user = userEvent.setup();
    useWorkspaceTabsStore.setState({ activeProjectId: "project-a" });
    const first = renderLibrary();
    await user.click(screen.getAllByRole("button", { name: "Add reference" })[0]);
    const keyA = screen
      .getByTestId("entity-setup")
      .getAttribute("data-draft-key");
    first.unmount();
    useEntityLibraryStore.setState({ createRequested: false });

    useWorkspaceTabsStore.setState({ activeProjectId: "project-b" });
    renderLibrary();
    await user.click(screen.getAllByRole("button", { name: "Add reference" })[0]);
    const keyB = screen
      .getByTestId("entity-setup")
      .getAttribute("data-draft-key");

    expect(keyA).toContain("project-a");
    expect(keyB).toContain("project-b");
  });

  it("discards the draft when the creator goes back to the entities", async () => {
    const user = userEvent.setup();
    useWorkspaceTabsStore.setState({ activeProjectId: "project-a" });
    renderLibrary();
    await user.click(screen.getAllByRole("button", { name: "Add reference" })[0]);
    const key =
      screen.getByTestId("entity-setup").getAttribute("data-draft-key") ??
      undefined;
    writeEntitySetupDraft(key, draft);

    await user.click(screen.getByRole("button", { name: "Back to references" }));

    expect(readEntitySetupDraft(key)).toBeNull();
  });

  it("opens the flow once per request, not on every later visit", () => {
    useEntityLibraryStore.getState().requestCreate();
    const first = renderLibrary();
    expect(screen.getByTestId("entity-setup")).toBeInTheDocument();
    expect(useEntityLibraryStore.getState().createRequested).toBe(false);
    first.unmount();

    renderLibrary();
    expect(screen.queryByTestId("entity-setup")).not.toBeInTheDocument();
  });

  it("starts the flow with the image a request preselected, replacing a draft", () => {
    useWorkspaceTabsStore.setState({ activeProjectId: "project-a" });
    const key = "entity-library:project-a";
    writeEntitySetupDraft(key, { ...draft, assetId: "old-asset" });
    useEntityLibraryStore.getState().requestCreate("image-1");

    renderLibrary();

    expect(
      screen.getByTestId("entity-setup").getAttribute("data-initial-asset-id")
    ).toBe("image-1");
    expect(readEntitySetupDraft(key)).toBeNull();
    expect(useEntityLibraryStore.getState().createAssetId).toBeNull();
  });

  it("holds Back to references while the entity is being saved", async () => {
    const user = userEvent.setup();
    renderLibrary();
    await user.click(screen.getAllByRole("button", { name: "Add reference" })[0]);
    await user.click(screen.getByRole("button", { name: "Start saving" }));

    expect(
      screen.getByRole("button", { name: "Back to references" })
    ).toBeDisabled();
  });

  it("opens a reference in its own workspace tab instead of a modal dialog", async () => {
    const user = userEvent.setup();
    const mara: Entity = {
      type: "entity",
      id: "entity-1",
      project_id: "project-a",
      kind: "character",
      name: "Mara",
      descriptor: "a tall woman with red hair",
      reference_images: [
        { type: "image", asset_id: "entity-1", uri: "asset://entity-1" }
      ]
    };
    mockUseEntities.mockReturnValue({ data: [mara], isLoading: false });
    useWorkspaceTabsStore.setState({ activeProjectId: "project-a" });
    renderLibrary();

    await user.click(screen.getAllByRole("button", { name: "Edit Mara" })[0]);

    const { tabs, activeTabId } = useWorkspaceTabsStore.getState();
    expect(activeTabId).toBe("entity:entity-1");
    expect(tabs).toEqual([
      expect.objectContaining({
        id: "entity:entity-1",
        type: "entity",
        ref: "entity-1",
        mode: "edit",
        title: "Mara",
        projectId: "project-a"
      })
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();

    // Clicking the title/kind below the portrait also opens/focuses the tab.
    useWorkspaceTabsStore.setState({ tabs: [], activeTabId: null });
    await user.click(screen.getByText("Mara"));
    expect(useWorkspaceTabsStore.getState().activeTabId).toBe("entity:entity-1");

    // Clicking Remove does not open the edit tab.
    useWorkspaceTabsStore.setState({ tabs: [], activeTabId: null });
    await user.click(screen.getByRole("button", { name: "Remove Mara" }));
    expect(mockDeleteMutate).toHaveBeenCalledWith("entity-1");
    expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(0);
  });

  it("shows the active project name in the shared page header kicker", () => {
    useWorkspaceTabsStore.setState({ activeProjectId: "project-a" });
    renderLibrary();
    expect(screen.getByText("Aurora")).toBeInTheDocument();
    expect(
      screen.queryByText("Aurora · Project references")
    ).not.toBeInTheDocument();
    expect(mockUseEntities).toHaveBeenCalledWith("project-a");
  });

  it("queries the user's personal project when activeProjectId is unset or loose", () => {
    useAuth.setState({ user: { id: "u1" } as never });
    useWorkspaceTabsStore.setState({
      activeProjectId: "default",
      personalProjectId: null
    });
    renderLibrary();
    expect(mockUseEntities).toHaveBeenCalledWith("personal:u1");
  });

  it("renders each entity once when the listing contains duplicate ids", () => {
    const consoleError = jest
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const mara: Entity = {
      type: "entity",
      id: "entity-dup",
      project_id: "project-a",
      kind: "character",
      name: "Mara",
      descriptor: "a tall woman with red hair",
      reference_images: [
        { type: "image", asset_id: "entity-dup", uri: "asset://entity-dup" }
      ]
    };
    mockUseEntities.mockReturnValue({ data: [mara, mara], isLoading: false });
    useWorkspaceTabsStore.setState({ activeProjectId: "project-a" });
    renderLibrary();

    expect(screen.getAllByText("Mara")).toHaveLength(1);
    expect(consoleError).not.toHaveBeenCalledWith(
      expect.stringContaining("same key"),
      expect.anything(),
      expect.anything()
    );
    consoleError.mockRestore();
  });
});
