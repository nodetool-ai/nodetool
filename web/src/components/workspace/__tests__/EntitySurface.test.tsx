/**
 * @jest-environment jsdom
 */
import React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import type { Entity } from "@nodetool-ai/protocol";
import mockTheme from "../../../__mocks__/themeMock";
import { useDocumentDraftStore } from "../../../stores/DocumentDraftStore";
import {
  useWorkspaceTabsStore,
  type WorkspaceTab
} from "../../../stores/WorkspaceTabsStore";

jest.mock("../../../hooks/useResolvedMediaUri");

const mockUseEntity = jest.fn();
const mockSave = jest.fn();
const mockSaveReset = jest.fn();
const mockDelete = jest.fn();
let mockSavePending = false;
let mockSaveError = false;
let mockDeleteError = false;
let mockDeleteErrorObj: Error | null = null;

jest.mock("../../../serverState/useEntities", () => ({
  useEntity: (id: string) => mockUseEntity(id),
  useSaveEntity: () => ({
    mutateAsync: mockSave,
    reset: mockSaveReset,
    isPending: mockSavePending,
    isError: mockSaveError
  }),
  useDeleteEntity: () => ({
    mutateAsync: mockDelete,
    isPending: false,
    isError: mockDeleteError,
    error: mockDeleteErrorObj
  })
}));

const mockOpenPageTab = jest.fn();
jest.mock("../openPageTab", () => ({
  openPageTab: (key: string) => mockOpenPageTab(key)
}));

const mockCreateAsset = jest.fn();
jest.mock("../../../stores/AssetStore", () => ({
  useAssetStore: {
    getState: () => ({
      createAsset: mockCreateAsset
    })
  }
}));

let capturedAgentProps: {
  entityId: string;
  name?: string | null;
  onBeforeSend?: () => Promise<void>;
} | null = null;

jest.mock("../../entities/EntityAgentPanel", () => ({
  __esModule: true,
  default: (props: {
    entityId: string;
    name?: string | null;
    onBeforeSend?: () => Promise<void>;
  }) => {
    capturedAgentProps = props;
    return (
      <div data-testid="entity-agent-panel">
        assistant for {props.name} ({props.entityId})
      </div>
    );
  }
}));

jest.mock("../../entities/EntityAssetPickerDialog", () => ({
  __esModule: true,
  default: ({
    open,
    onPick
  }: {
    open: boolean;
    onPick: (assetId: string) => void;
  }) =>
    open ? (
      <button type="button" onClick={() => onPick("asset-2")}>
        pick asset-2
      </button>
    ) : null
}));

jest.mock("../../entities/GenerateReferenceDialog", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);

import EntitySurface from "../EntitySurface";

const mara: Entity = {
  type: "entity",
  id: "entity-1",
  project_id: "project-a",
  kind: "character",
  name: "Mara",
  descriptor: "a tall woman with red hair",
  description: "Lead freighter pilot in Act 1.",
  voice_id: "voice-1",
  tags: ["hero", "pilot"],
  palette: [{ name: "Rust", hex: "#b45309" }],
  lora: { asset_id: "lora-1", scale: 0.8 },
  reference_images: [
    { type: "image", asset_id: "asset-1", uri: "asset://asset-1" }
  ]
};

const entityTab: WorkspaceTab = {
  id: "entity:entity-1",
  type: "entity",
  ref: "entity-1",
  mode: "edit",
  title: "Initial title",
  projectId: "project-a"
};

const renderSurface = (tab = entityTab, active = true) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <EntitySurface refId={tab.ref} active={active} tab={tab} />
    </ThemeProvider>
  );

describe("EntitySurface", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    capturedAgentProps = null;
    mockSavePending = false;
    mockSaveError = false;
    mockDeleteError = false;
    mockDeleteErrorObj = null;
    mockUseEntity.mockReturnValue({
      data: mara,
      isLoading: false,
      error: null
    });
    mockSave.mockImplementation(
      async (input: {
        assetId: string;
        projectId?: string;
        kind: Entity["kind"];
        name: string;
        descriptor: string;
        description?: string;
        voice_id?: string | null;
        tags?: string[];
        palette?: Entity["palette"];
        lora?: Entity["lora"];
        reference_asset_id?: string;
      }): Promise<Entity> => ({
        ...mara,
        id: input.assetId,
        project_id: input.projectId ?? mara.project_id,
        kind: input.kind,
        name: input.name,
        descriptor: input.descriptor,
        description: input.description,
        voice_id: input.voice_id ?? null,
        tags: input.tags ?? [],
        palette: input.palette ?? null,
        lora: input.lora ?? mara.lora,
        reference_images: input.reference_asset_id
          ? [
              {
                type: "image",
                asset_id: input.reference_asset_id,
                uri: `asset://${input.reference_asset_id}`
              }
            ]
          : mara.reference_images
      })
    );
    mockDelete.mockResolvedValue(undefined);
    mockCreateAsset.mockResolvedValue({ id: "asset-uploaded" });
    useDocumentDraftStore.setState({
      dirtyTabs: {},
      savingTabs: {},
      codeDrafts: {}
    });
    useWorkspaceTabsStore.setState({
      tabs: [entityTab],
      activeTabId: entityTab.id,
      activeProjectId: "project-a",
      projectSessions: {}
    });
  });

  it("renders inline title + kind dropdown, uniform hero actions, human-friendly fields, and saves cleanly via Cmd+S", async () => {
    const user = userEvent.setup();
    renderSurface();

    // No DocumentBar toolbar, no duplicate Name text box or Kind segmented row.
    expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    expect(screen.getByText("Saved")).toBeInTheDocument();

    const heroCard = screen.getByTestId("entity-hero-card");
    const heroImg = within(heroCard).getByRole("img", { name: "Mara" });
    expect(heroImg).toHaveAttribute("src", "https://assets.test/asset-1");
    expect(
      within(heroCard).getByRole("button", { name: "Library" })
    ).toBeInTheDocument();
    expect(
      within(heroCard).getByRole("button", { name: "Upload" })
    ).toBeInTheDocument();
    expect(
      within(heroCard).getByRole("button", { name: "Generate" })
    ).toBeInTheDocument();
    expect(useWorkspaceTabsStore.getState().tabs[0]?.title).toBe("Mara");

    // Extended metadata renders cleanly (production notes, single interactive tag chips, voice combobox with chevron, color palette, LoRA).
    expect(screen.getByLabelText(/Production notes/)).toHaveValue(
      "Lead freighter pilot in Act 1."
    );
    expect(screen.getByLabelText(/Voice/)).toHaveValue("Voice 1 (custom)");
    expect(screen.getByRole("button", { name: "Open" })).toBeInTheDocument();
    expect(screen.getAllByText("hero")).toHaveLength(1);
    expect(screen.getAllByText("pilot")).toHaveLength(1);
    expect(screen.getByText("Rust")).toBeInTheDocument();
    expect(screen.getByText("#b45309")).toBeInTheDocument();
    expect(screen.getByText("LoRA attached")).toBeInTheDocument();
    expect(useDocumentDraftStore.getState().dirtyTabs[entityTab.id]).toBeFalsy();

    // Edit inline title (click -> clear shows validation error -> type new name -> Enter commits).
    await user.click(screen.getByRole("button", { name: "Rename Mara" }));
    const nameInput = screen.getByLabelText("Name");
    fireEvent.change(nameInput, { target: { value: "" } });
    expect(screen.getByRole("alert")).toHaveTextContent("Name is required");
    fireEvent.change(nameInput, { target: { value: "Mara Vance" } });
    fireEvent.keyDown(nameInput, { key: "Enter" });
    expect(
      screen.getByRole("button", { name: "Rename Mara Vance" })
    ).toBeInTheDocument();

    // Add a tag via Enter and add a color swatch.
    const tagsInput = screen.getByLabelText("Tags");
    fireEvent.change(tagsInput, { target: { value: "veteran" } });
    fireEvent.keyDown(tagsInput, { key: "Enter" });
    expect(screen.getByText("veteran")).toBeInTheDocument();

    const hexInput = screen.getByPlaceholderText("#3b82f6");
    fireEvent.change(hexInput, { target: { value: "#1e293b" } });
    fireEvent.change(screen.getByPlaceholderText("Color name (optional)"), {
      target: { value: "Slate" }
    });
    await user.click(screen.getByRole("button", { name: "Add color" }));
    expect(screen.getByText("Slate")).toBeInTheDocument();
    expect(screen.getByText("#1e293b")).toBeInTheDocument();

    expect(useDocumentDraftStore.getState().dirtyTabs[entityTab.id]).toBe(true);

    // Trigger immediate save with Cmd+S.
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });

    await waitFor(() => {
      expect(mockSave).toHaveBeenCalledWith(
        expect.objectContaining({
          assetId: "entity-1",
          projectId: "project-a",
          kind: "character",
          name: "Mara Vance",
          descriptor: "a tall woman with red hair",
          description: "Lead freighter pilot in Act 1.",
          voice_id: "voice-1",
          tags: ["hero", "pilot", "veteran"],
          palette: [
            { name: "Rust", hex: "#b45309" },
            { name: "Slate", hex: "#1e293b" }
          ],
          lora: { asset_id: "lora-1", scale: 0.8 },
          reference_asset_id: "asset-1"
        })
      );
    });
    await waitFor(() => {
      expect(useDocumentDraftStore.getState().dirtyTabs[entityTab.id]).toBe(
        false
      );
    });
  });

  it("collapses empty notes, tags, and non-style palette behind disclosures and switches kind via the header pill", async () => {
    const user = userEvent.setup();
    mockUseEntity.mockReturnValue({
      data: { ...mara, description: "", tags: [], palette: [] },
      isLoading: false,
      error: null
    });
    renderSurface();

    // Empty optional sections start collapsed for a character reference.
    expect(screen.queryByLabelText(/Production notes/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Tags")).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText("#3b82f6")).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Add production notes" })
    );
    expect(screen.getByLabelText(/Production notes/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add tag" }));
    const tagsInput = screen.getByLabelText("Tags");
    await user.type(tagsInput, "noir, lead{Enter}");
    expect(screen.getByText("noir")).toBeInTheDocument();
    expect(screen.getByText("lead")).toBeInTheDocument();
    await user.keyboard("{Backspace}");
    expect(screen.queryByText("lead")).not.toBeInTheDocument();

    // Switch kind to Style via the quiet header dropdown: hides Voice and expands Color palette upfront.
    expect(screen.getByLabelText(/Voice/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Reference kind" }));
    await user.click(screen.getByRole("menuitemradio", { name: "Style" }));
    expect(screen.queryByLabelText(/Voice/)).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText("#3b82f6")).toBeInTheDocument();
  });

  it("mounts the docked CodeAct assistant pane on desktop, toggles visibility cleanly, and flushes dirty edits before sending", async () => {
    const user = userEvent.setup();
    renderSurface();

    const dock = screen.getByTestId("entity-assistant-dock");
    expect(dock).toBeVisible();
    expect(screen.getByTestId("entity-agent-panel")).toHaveTextContent(
      "assistant for Mara (entity-1)"
    );

    // Toggle assistant closed — stays mounted (hidden via display:none) so thread survives.
    const toggle = screen.getByRole("button", { name: "Assistant" });
    await user.click(toggle);
    expect(dock).not.toBeVisible();

    await user.click(toggle);
    expect(dock).toBeVisible();

    // Dirty edits flush automatically when onBeforeSend fires before a chat turn.
    await user.click(screen.getByRole("button", { name: "Rename Mara" }));
    const nameInput = screen.getByLabelText("Name");
    await user.clear(nameInput);
    await user.type(nameInput, "Mara Vance");
    await act(async () => {
      await capturedAgentProps?.onBeforeSend?.();
    });
    expect(mockSave).toHaveBeenCalledTimes(1);
  });

  it("live-updates fields modified by the assistant without clobbering active unsaved user edits", async () => {
    const user = userEvent.setup();
    const { rerender } = renderSurface();

    // User locally edits Name (unsaved).
    await user.click(screen.getByRole("button", { name: "Rename Mara" }));
    const nameInput = screen.getByLabelText("Name");
    await user.clear(nameInput);
    await user.type(nameInput, "Mara Unsaved");

    // Assistant calls update_entity to swap the image and add a palette swatch.
    mockUseEntity.mockReturnValue({
      data: {
        ...mara,
        descriptor: "tall red-haired freighter pilot in weathered flight jacket",
        palette: [
          { name: "Rust", hex: "#b45309" },
          { name: "Cobalt", hex: "#1d4ed8" }
        ],
        reference_images: [
          { type: "image", asset_id: "asset-99", uri: "asset://asset-99" }
        ]
      },
      isLoading: false,
      error: null
    });

    rerender(
      <ThemeProvider theme={mockTheme}>
        <EntitySurface refId={entityTab.ref} active tab={{ ...entityTab }} />
      </ThemeProvider>
    );

    // Unsaved name stays intact while assistant-updated image, prompt description, and palette appear live.
    expect(screen.getByLabelText("Name")).toHaveValue("Mara Unsaved");
    expect(screen.getByLabelText(/Prompt description/)).toHaveValue(
      "tall red-haired freighter pilot in weathered flight jacket"
    );
    expect(screen.getByText("Cobalt")).toBeInTheDocument();
    expect(
      within(screen.getByTestId("entity-hero-card")).getByRole("img")
    ).toHaveAttribute("src", "https://assets.test/asset-99");
  });

  it("confirms before removing the reference via the overflow menu", async () => {
    const user = userEvent.setup();
    renderSurface();

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(
      screen.getByRole("menuitem", { name: "Remove reference" })
    );
    expect(
      screen.getByText(/will stop being a reference/i)
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(mockDelete).toHaveBeenCalledWith("entity-1");
  });

  it("renders a clean recovery view when the reference was removed", async () => {
    const user = userEvent.setup();
    useDocumentDraftStore.getState().setDirty(entityTab.id, true);
    mockUseEntity.mockReturnValue({
      data: null,
      isLoading: false,
      error: null
    });
    renderSurface();

    expect(screen.getByText("No references yet")).toBeInTheDocument();
    expect(
      useDocumentDraftStore.getState().dirtyTabs[entityTab.id]
    ).toBeUndefined();

    await user.click(
      screen.getByRole("button", { name: "Back to references" })
    );
    expect(mockOpenPageTab).toHaveBeenCalledWith("entities");

    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(0);
  });

  it("renders an error banner when loading fails", () => {
    mockUseEntity.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new Error("Asset not found")
    });
    renderSurface();

    expect(screen.getByText("Asset not found")).toBeInTheDocument();
  });

  it("renders an error banner when removing the reference fails", () => {
    mockDeleteError = true;
    mockDeleteErrorObj = new Error("Could not delete reference");
    renderSurface();

    expect(screen.getByText("Could not delete reference")).toBeInTheDocument();
  });

  it("preserves in-flight edits made while a save is pending and clears stale save errors on edit", async () => {
    const user = userEvent.setup();
    let resolveSave!: (value: Entity) => void;
    mockSave.mockImplementationOnce(
      () =>
        new Promise<Entity>((resolve) => {
          resolveSave = resolve;
        })
    );
    renderSurface();

    await user.click(screen.getByRole("button", { name: "Rename Mara" }));
    const nameInput = screen.getByLabelText("Name");
    fireEvent.change(nameInput, { target: { value: "Mara Vance" } });
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });

    await waitFor(() => {
      expect(mockSave).toHaveBeenCalledTimes(1);
    });

    // Edit prompt description while the first save is still in flight.
    const descriptorInput = screen.getByLabelText(/Prompt description/);
    fireEvent.change(descriptorInput, {
      target: { value: "a tall woman with red hair wearing a flight jacket" }
    });

    // Resolve the first save with the older snapshot.
    await act(async () => {
      resolveSave({ ...mara, name: "Mara Vance" });
    });

    expect(descriptorInput).toHaveValue(
      "a tall woman with red hair wearing a flight jacket"
    );
    expect(useDocumentDraftStore.getState().dirtyTabs[entityTab.id]).toBe(true);

    // Editing while a stale save error is present resets the mutation error state.
    mockSaveError = true;
    renderSurface();
    fireEvent.change(screen.getAllByLabelText(/Prompt description/)[1], {
      target: { value: "a tall woman with red hair!" }
    });
    expect(mockSaveReset).toHaveBeenCalled();
  });
});
