/**
 * @jest-environment jsdom
 */
import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import type { Entity } from "@nodetool-ai/protocol";
import mockTheme from "../../../__mocks__/themeMock";

jest.mock("../../node/ImageRefPreview", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);

const mockDelete = jest.fn();
const mockUseEntities = jest.fn();

jest.mock("../../../serverState/useEntities", () => ({
  useEntities: () => mockUseEntities(),
  useDeleteEntity: () => ({ mutate: mockDelete })
}));

jest.mock("../EntityAssetPickerDialog", () => ({
  __esModule: true,
  default: ({ open }: { open: boolean }) =>
    open ? <div data-testid="asset-picker" /> : null
}));

jest.mock("../EntityEditorDialog", () => ({
  __esModule: true,
  default: ({ entity }: { entity?: Entity }) => (
    <div data-testid="entity-editor">{entity?.name ?? "new"}</div>
  )
}));

import EntityListPanel, { CreateEntityButton } from "../EntityListPanel";
import { useWorkspaceTabsStore } from "../../../stores/WorkspaceTabsStore";

const entity: Entity = {
  type: "entity",
  id: "asset-1",
  kind: "character",
  name: "Mara",
  descriptor: "a tall woman with red hair"
};

const renderWithTheme = (ui: React.ReactElement) =>
  render(<ThemeProvider theme={mockTheme}>{ui}</ThemeProvider>);

describe("EntityListPanel", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useWorkspaceTabsStore.setState({
      tabs: [],
      activeTabId: null,
      activeProjectId: null,
      projectSessions: {}
    });
  });

  it("lists the entities", () => {
    mockUseEntities.mockReturnValue({ data: [entity], isLoading: false });
    renderWithTheme(<EntityListPanel projectId="default" />);
    expect(screen.getByText("Mara")).toBeInTheDocument();
  });

  it("points at the + button when there is nothing to show", () => {
    mockUseEntities.mockReturnValue({ data: [], isLoading: false });
    renderWithTheme(<EntityListPanel projectId="default" />);
    expect(screen.getByText("No references yet")).toBeInTheDocument();
  });

  it("removes an entity through the delete mutation", async () => {
    mockUseEntities.mockReturnValue({ data: [entity], isLoading: false });
    renderWithTheme(<EntityListPanel projectId="default" />);
    await userEvent.click(screen.getByRole("button", { name: /remove/i }));
    expect(mockDelete).toHaveBeenCalledWith("asset-1");
  });

  it("opens an entity in a workspace tab when edit is clicked", async () => {
    mockUseEntities.mockReturnValue({ data: [entity], isLoading: false });
    renderWithTheme(<EntityListPanel projectId="project-a" />);
    await userEvent.click(screen.getByRole("button", { name: /edit/i }));

    expect(screen.queryByTestId("entity-editor")).not.toBeInTheDocument();
    expect(useWorkspaceTabsStore.getState().activeTabId).toBe("entity:asset-1");
    expect(useWorkspaceTabsStore.getState().tabs).toEqual([
      expect.objectContaining({
        id: "entity:asset-1",
        type: "entity",
        ref: "asset-1",
        mode: "edit",
        title: "Mara",
        projectId: "project-a"
      })
    ]);
  });
});

describe("CreateEntityButton", () => {
  it("opens the asset picker", async () => {
    renderWithTheme(<CreateEntityButton projectId="project-a" />);
    expect(screen.queryByTestId("asset-picker")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /new reference/i }));
    expect(screen.getByTestId("asset-picker")).toBeInTheDocument();
  });
});
